import type { Database, DatabaseQuery, MemoryQuery } from "@plaios/core/domain";
import {
  TABLES,
  type StoredDetail,
  type StoredEdge,
  type StoredNode,
} from "./internal-types.js";
import { createGraphSchema } from "./schema.js";
import { GraphImages } from "./graph-images.js";
import { belongsTo } from "./graph-values.js";
import { unavailable } from "./image-files.js";
import { CHUNK_EDGE, isChunkedParent, isChunkOf } from "./memory-chunker.js";
import type { VectorStore } from "./types.js";

export class GraphStore {
  readonly images: GraphImages;

  constructor(
    private readonly database: Database,
    private readonly vectorStore: VectorStore | undefined,
    private readonly maxEdgesPerNode: number,
    cwd: string | undefined,
    clock: () => Date,
  ) {
    this.images = new GraphImages(database, cwd, clock);
  }

  initialize(): Promise<void> {
    return this.database.init(createGraphSchema());
  }

  node(id: string): Promise<StoredNode | undefined> {
    return this.database.get<StoredNode>(TABLES.nodes, id);
  }

  nodes({ userId, type, excludeType }: { userId?: string; type?: string; excludeType?: string } = {}) {
    return this.database.get<StoredNode>(TABLES.nodes, {
      where: { ...(userId ? { userId } : {}), ...(type ? { type } : {}) },
      ...(excludeType ? { exclude: { type: excludeType } } : {}),
    });
  }

  candidateNodes(
    query: MemoryQuery,
    limit: number,
  ): Promise<readonly StoredNode[]> {
    const where: Record<string, unknown> = {};
    if (query.userId !== undefined) where.userId = query.userId;
    if (query.sessionId !== undefined) where.sessionId = query.sessionId;
    if (query.kinds?.length === 1) where.kind = query.kinds[0];

    return this.candidates<StoredNode>(TABLES.nodes, {
      where,
      exclude: durableOnly(query) && !where.kind ? { kind: "working" } : undefined,
      orderBy: [{
        field: "createdAt",
        direction: query.order === "newest" ? "desc" : "asc",
      }],
      limit,
    }, query.text?.trim() ? (node) => !isChunkedParent(node) : undefined);
  }

  edge(id: string): Promise<StoredEdge | undefined> {
    return this.database.get<StoredEdge>(TABLES.edges, id);
  }

  outgoing(sourceId: string): Promise<readonly StoredEdge[]> {
    return this.database.get<StoredEdge>(TABLES.edges, { where: { sourceId } });
  }

  /** Cleanup follows only generated, scoped rows, independent of the traversal budget. */
  async chunks(parent: StoredNode): Promise<StoredNode[]> {
    if (!isChunkedParent(parent)) return [];

    const links = await this.database.get<StoredEdge>(TABLES.edges, {
      where: { targetId: parent.id, type: CHUNK_EDGE },
    });
    const children: StoredNode[] = [];

    for (const { sourceId } of links) {
      const child = await this.node(sourceId);

      if (child && isChunkOf(child, parent)) children.push(child);
    }

    return children;
  }

  async incidentEdges(nodeId: string, query?: MemoryQuery): Promise<readonly StoredEdge[]> {
    const limit = this.maxEdgesPerNode;
    const exclude = durableOnly(query) ? { type: "retrieved-context" } : undefined;
    const [outgoing, incoming] = await Promise.all([
      this.candidates<StoredEdge>(TABLES.edges, {
        where: { sourceId: nodeId },
        exclude,
        limit,
      }),
      this.candidates<StoredEdge>(TABLES.edges, {
        where: { targetId: nodeId },
        exclude,
        limit,
      }),
    ]);
    const unique = new Map(
      [...outgoing, ...incoming].map((edge) => [edge.id, edge]),
    );
    return [...unique.values()].slice(0, limit);
  }

  private async candidates<T extends StoredNode | StoredEdge>(
    table: string,
    query: DatabaseQuery & { limit: number },
    include?: (row: T) => boolean,
  ): Promise<readonly T[]> {
    const page = await this.database.get<T>(table, query);
    if (!query.exclude && !include) return page;

    // Older stores may ignore exclude. Chunked originals also occupy rows without being text hits.
    const excluded = Object.entries(query.exclude ?? {});
    const keep = (row: T) => (!include || include(row)) && excluded.every(([key, value]) => row[key] !== value);
    const matches = page.filter(keep);
    let previous = page;
    let offset = page.length;
    let pageSize = query.limit;

    while (matches.length < query.limit && previous.length === pageSize) {
      // Refill a shortfall without loading another complete scan when just one parent was skipped.
      pageSize = Math.min(query.limit, Math.max(64, query.limit - matches.length));
      const next = await this.database.get<T>(table, { ...query, offset, limit: pageSize });
      if (next[0]?.id === previous[0]?.id) break;

      matches.push(...next.filter(keep));
      offset += next.length;
      previous = next;
    }

    return matches.slice(0, query.limit);
  }

  async saveNode(node: StoredNode, current: StoredNode | undefined): Promise<void> {
    // A competing first insert must fail instead of overwriting another owner's new row.
    if (current) {
      await this.database.set(TABLES.nodes, node.id, node);
    } else {
      // Reusing an orphaned ID must never transfer an attachment to a different owner.
      await this.images.requireUnattached(node.id);
      await this.database.add(TABLES.nodes, node);
    }

    if (node.userId !== null && !belongsTo(node, node.userId)) return;

    if (isChunkedParent(node)) {
      if (current && !isChunkedParent(current)) await this.vectorStore?.remove(node.id);

      return;
    }

    await this.vectorStore?.upsert(node.id, node.embedding, {
      type: node.type,
      userId: node.userId,
      sessionId: node.sessionId,
    });
  }

  async saveDetail(
    nodeId: string,
    type: string,
    data: Record<string, unknown>,
    updatedAt: Date,
  ): Promise<void> {
    const [existing] = await this.database.get<StoredDetail>(TABLES.details, {
      where: { nodeId, type },
      limit: 1,
    });
    const id = existing?.id ?? JSON.stringify([nodeId, type]);
    const detail: StoredDetail = { id, nodeId, type, data, updatedAt };

    if (existing) await this.database.set(TABLES.details, id, detail);
    else await this.database.add(TABLES.details, detail);
  }

  async saveEdge(edge: StoredEdge, current: StoredEdge | undefined): Promise<void> {
    if (current) await this.database.set(TABLES.edges, edge.id, edge);
    else await this.database.add(TABLES.edges, edge);
  }

  updateNode(current: StoredNode, patch: Partial<StoredNode>) {
    return this.database.set(TABLES.nodes, current.id, { ...current, ...patch });
  }

  async removeNodes(ids: Iterable<string>): Promise<number> {
    const targets = new Set(ids);

    if (!targets.size) return 0;

    await this.images.removeForNodes(targets).catch(unavailable);
    let removed = 0;

    for (const id of targets) {
      if (await this.removeNode(id)) removed++;
    }

    return removed;
  }

  private async removeNode(id: string): Promise<boolean> {
    // Deletion must cover every edge even if the traversal budget is smaller than the degree.
    await Promise.all([
      this.database.delete(TABLES.edges, { where: { sourceId: id } }),
      this.database.delete(TABLES.edges, { where: { targetId: id } }),
      this.database.delete(TABLES.details, { where: { nodeId: id } }),
    ]);
    await this.vectorStore?.remove(id);
    return (await this.database.delete(TABLES.nodes, id)) > 0;
  }

  async clear(): Promise<number> {
    const vectorStore = this.vectorStore;
    const nodes = vectorStore && !vectorStore.clear ? await this.nodes() : [];

    await this.images.clear().catch(unavailable);
    await this.database.delete(TABLES.edges, {});
    await this.database.delete(TABLES.details, {});
    const count = await this.database.delete(TABLES.nodes, {});

    if (vectorStore?.clear) await vectorStore.clear();
    else if (vectorStore) {
      await Promise.all(nodes.map((node) => vectorStore.remove(node.id)));
    }

    return count;
  }

  /** Undefined when no vector store is configured. */
  vectorQuery(
    vector: readonly number[],
    limit: number,
    filter: Readonly<Record<string, unknown>>,
  ) {
    return this.vectorStore?.query(vector, limit, filter);
  }
}

function durableOnly(query?: MemoryQuery): boolean {
  return Boolean(query?.kinds?.length && !query.kinds.includes("working"));
}
