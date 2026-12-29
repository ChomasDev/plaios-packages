import type { MemoryEntry } from "@plaios/core/domain";
import { assetNamespace, protectedRecord } from "./asset-values.js";
import {
  asRecord,
  belongsTo,
  cloneEntry,
  edgeId,
  entityKeys,
  isRecord,
  labelFor,
  sameScope,
  searchableText,
  validIdentity,
} from "./graph-values.js";
import type { StoredEdge, StoredNode } from "./internal-types.js";
import { CHUNK_EDGE, chunksFor, isChunkOf } from "./memory-chunker.js";
import { bounded, nonNegative, type ResolvedGraphOptions } from "./options.js";
import { GraphRetriever } from "./graph-retriever.js";
import { GraphStore } from "./graph-store.js";
import {
  MemoryEdgeType,
  MemoryNodeType,
  type EdgeType,
  type EmbeddingProvider,
  type EntityExtractor,
  type EntityMention,
  type GraphEdge,
  type GraphNode,
} from "./types.js";
import { toGraphNode } from "./node-mapper.js";

export class GraphWriter {
  constructor(
    private readonly store: GraphStore,
    private readonly retriever: GraphRetriever,
    private readonly embedder: EmbeddingProvider,
    private readonly extractor: EntityExtractor,
    private readonly options: ResolvedGraphOptions,
  ) {}

  async remember(entry: MemoryEntry): Promise<void> {
    const current = await this.store.node(entry.id);
    const canIndex = entry.userId == null || validIdentity(entry.userId, entry.metadata);

    if (current && (!current.entry || !sameScope(current, entry) || current.metadata.chunkOf !== undefined
      || (current.userId !== null && (!canIndex || !belongsTo(current, current.userId))))) {
      throw new Error("Memory id is unavailable");
    }

    const addedMemoryDate = current?.createdAt ?? entry.addedMemoryDate ?? entry.createdAt;
    const metadata = { ...entry.metadata };

    // The parent may have been read back from get() before being edited.
    delete metadata.chunkCount;
    delete metadata.chunkIndex;
    delete metadata.chunkOf;

    const parent = cloneEntry({ ...entry, metadata, addedMemoryDate });

    // Keep an ambiguous record out of the owner's graph and any external indexing providers.
    if (!canIndex) {
      await this.saveMemory(parent, current);

      return;
    }

    const mentions = await this.extractor.extract(parent);
    const chunks = chunksFor(parent, mentions, this.options);
    const existing = new Map((current ? await this.store.chunks(current) : []).map((node) => [node.id, node]));

    // Check every generated ID before changing the original, including collisions with ordinary memories.
    for (const chunk of chunks) {
      if (existing.has(chunk.id)) continue;

      const previous = await this.store.node(chunk.id);

      if (!previous) continue;

      if (!current || !isChunkOf(previous, current)) {
        throw new Error("Memory chunk id is unavailable");
      }

      existing.set(chunk.id, previous);
    }

    // Rechunking may change the meaning of an existing ID or remove it entirely.
    for (const previous of existing.values()) {
      const index = Number(previous.entry?.metadata?.chunkIndex);

      if (chunks[index]?.content !== previous.entry?.content) {
        await this.store.images.requireUnattached(previous.id);
      }
    }

    const searchable = chunks.length ? chunks : [parent];
    const embeddings = await this.embedder.embed(searchable.map((item) =>
      searchableText(MemoryNodeType.Memory, item.kind, item.content, {
        ...item.metadata,
        addedMemoryDate,
        factDate: item.factDate,
      })));

    if (chunks.length) parent.metadata = { ...metadata, chunkCount: chunks.length };

    const node = await this.saveMemory(parent, current, chunks.length ? [] : embeddings[0]);
    const references = await this.rememberMentions(node, mentions, this.options.clock());

    for (const [index, chunk] of chunks.entries()) {
      await this.saveMemory(chunk, existing.get(chunk.id), embeddings[index]);
      existing.delete(chunk.id);
      await this.saveEdge({ sourceId: chunk.id, targetId: parent.id, type: CHUNK_EDGE });

      const people = chunk.metadata?.people;

      if (!Array.isArray(people)) continue;

      for (const name of people) {
        const targetId = references.get(referenceKey(MemoryNodeType.Person, name));

        if (targetId) await this.saveEdge({ sourceId: chunk.id, targetId, type: MemoryEdgeType.Mentions });
      }
    }

    await this.store.removeNodes(existing.keys());
  }

  private async saveMemory(
    entry: MemoryEntry,
    current: StoredNode | undefined,
    embedding: readonly number[] = [],
  ): Promise<StoredNode> {
    const now = this.options.clock();
    const addedMemoryDate = entry.addedMemoryDate ?? entry.createdAt;
    const node: StoredNode = {
      id: entry.id,
      type: MemoryNodeType.Memory,
      label: labelFor(entry.content),
      data: entry.content ?? null,
      entry,
      metadata: { ...entry.metadata },
      embedding: [...embedding],
      userId: entry.userId ?? null,
      sessionId: entry.sessionId ?? null,
      kind: entry.kind,
      weight: current
        ? this.retriever.weight(current, now)
        : nonNegative(entry.importance ?? 1, "importance"),
      accessCount: current?.accessCount ?? 0,
      createdAt: addedMemoryDate,
      updatedAt: now,
      lastAccessedAt: current?.lastAccessedAt ?? null,
      weightUpdatedAt: now,
    };
    await this.store.saveNode(node, current);
    await this.store.saveDetail(node.id, node.type, {
      ...entry.metadata,
      kind: entry.kind,
      content: entry.content,
      addedMemoryDate,
      factDate: entry.factDate,
    }, now);

    return node;
  }

  private async resolveNode(input: GraphNode) {
    if (input.id) return { id: input.id, current: await this.store.node(input.id) };

    // Old IDs shared one key space for users, sessions and global records.
    const { legacy, scoped } = entityKeys(input.type, input.label, input);
    const previous = await this.store.node(legacy);
    if (previous && !protectedRecord(previous) && sameScope(previous, input) && previous.type === input.type &&
      previous.label.trim().toLowerCase() === input.label.trim().toLowerCase()) {
      return { id: legacy, current: previous };
    }

    const current = await this.store.node(scoped);

    // A legacy collection may have occupied the generic ID before libraries had their own keys.
    if ((!current || protectedRecord(current)) && !assetNamespace(input.metadata?.namespace)) {
      const id = "generic-" + scoped;
      const alternate = await this.store.node(id);

      // Continue using a previous alternate even after the legacy collection was removed.
      if (current || alternate) return { id, current: alternate };
    }

    return { id: scoped, current };
  }

  async upsertNode(input: GraphNode): Promise<GraphNode> {
    const now = this.options.clock();
    const { id, current } = await this.resolveNode(input);

    const changesCollection = current && (protectedRecord(current) || assetNamespace(input.metadata?.namespace))
      && current.metadata.namespace !== input.metadata?.namespace;
    const invalidOwner = current && protectedRecord(current)
      && (!validIdentity(input.userId, input.metadata) || !belongsTo(current, input.userId));

    if (current && (changesCollection || invalidOwner || current.entry || current.type !== input.type || !sameScope(current, input))) {
      throw new Error("Graph node id is unavailable");
    }

    const data = mergeData(current?.data, input.data);
    const [embedding = []] = await this.embedder.embed([
      searchableText(input.type, input.label, data, input.metadata),
    ]);
    const stored: StoredNode = {
      id,
      type: input.type,
      label: input.label,
      data,
      entry: null,
      metadata: { ...current?.metadata, ...input.metadata },
      embedding: [...embedding],
      userId: input.userId ?? null,
      sessionId: input.sessionId ?? current?.sessionId ?? null,
      kind: input.kind ?? current?.kind ?? "semantic",
      weight: current
        ? this.retriever.weight(current, now)
        : nonNegative(input.weight ?? 1, "weight"),
      accessCount: current?.accessCount ?? 0,
      createdAt: current?.createdAt ?? input.createdAt ?? now,
      updatedAt: now,
      lastAccessedAt: current?.lastAccessedAt ?? null,
      weightUpdatedAt: now,
    };
    await this.store.saveNode(stored, current);
    await this.store.saveDetail(id, input.type, asRecord(data), now);
    return toGraphNode(stored, this.retriever.weight(stored, now));
  }

  /** Memory.associate supplies userId. Trusted callers select and verify their endpoints in this same queue. */
  async link(edge: GraphEdge, userId?: string): Promise<GraphEdge> {
    const [source, target] = await Promise.all([
      this.store.node(edge.sourceId),
      this.store.node(edge.targetId),
    ]);

    if (userId !== undefined && (!source || !target || !belongsTo(source, userId) || !belongsTo(target, userId))) {
      throw new Error("Memory association endpoints are unavailable");
    }

    if (!source || !target) {
      throw new Error(
        `Cannot link missing graph nodes: ${edge.sourceId} -> ${edge.targetId}`,
      );
    }

    if (!sameScope(source, target)) {
      throw new Error("Cannot link graph nodes belonging to different users or anonymous sessions");
    }

    if (userId && (protectedRecord(source) || protectedRecord(target))) {
      const recalled = source.entry?.kind === "working" && source.metadata.namespace === "chat-history"
        && edge.type === "retrieved-context" && edge.metadata?.namespace === undefined;

      if (!recalled) {
        throw new Error("Memory association endpoints are unavailable");
      }
    }

    return this.saveEdge(edge);
  }

  /** Internal mention and chunk edges already have verified endpoints in this write. */
  private async saveEdge(edge: GraphEdge): Promise<GraphEdge> {
    const now = this.options.clock();
    const id = edge.id ?? edgeId(edge.sourceId, edge.type, edge.targetId);
    const current = await this.store.edge(id);

    if (current && (current.sourceId !== edge.sourceId || current.targetId !== edge.targetId || current.type !== edge.type)) {
      throw new Error("Graph edge id is unavailable");
    }

    const stored: StoredEdge = {
      id,
      sourceId: edge.sourceId,
      targetId: edge.targetId,
      type: edge.type,
      weight: bounded(edge.weight ?? current?.weight ?? 1, "edge weight"),
      metadata: { ...current?.metadata, ...edge.metadata },
      createdAt: current?.createdAt ?? edge.createdAt ?? now,
      updatedAt: now,
    };
    await this.store.saveEdge(stored, current);
    return { ...stored, type: stored.type as EdgeType };
  }

  private async rememberMentions(
    memory: StoredNode,
    mentions: readonly EntityMention[],
    now: Date,
  ): Promise<Map<string, string>> {
    const references = new Map<string, string>();
    for (const mention of mentions) {
      const node = await this.upsertNode({
        id: "",
        type: mention.type,
        label: mention.name,
        data: mention.data ?? {},
        userId: memory.userId ?? undefined,
        sessionId: memory.sessionId ?? undefined,
        kind: "semantic",
        createdAt: now,
      });
      references.set(referenceKey(mention.type, mention.name), node.id);
      await this.saveEdge({
        sourceId: memory.id,
        targetId: node.id,
        type: MemoryEdgeType.Mentions,
      });
    }
    for (const mention of mentions) {
      if (!mention.relatedTo) continue;
      const sourceId = references.get(mention.relatedTo.toLowerCase());
      const targetId = references.get(referenceKey(mention.type, mention.name));
      if (!sourceId || !targetId || sourceId === targetId) continue;
      await this.saveEdge({
        sourceId,
        targetId,
        type: mention.relation ?? MemoryEdgeType.RelatedTo,
      });
    }

    return references;
  }
}

function mergeData(current: unknown, incoming: unknown): unknown {
  if (!isRecord(current) || !isRecord(incoming)) return incoming;
  return { ...current, ...incoming };
}

function referenceKey(type: string, name: string): string {
  return `${type}:${name}`.toLowerCase();
}
