import type {
  AssetLibrary,
  AssetLibraryProvider,
  Capability,
  CapabilityExecutionContext,
  CapabilityManifest,
  CapabilityResult,
  Memory,
  MemoryAssociation,
  MemoryEntry,
  MemoryIndex,
  MemoryQuery,
} from "@plaios/core/domain";
import { randomUUID } from "node:crypto";
import { createAssetLibrary } from "./asset-library.js";
import { checkedScope, protectedRecord, type AssetScope } from "./asset-values.js";
import { DefaultEntityExtractor } from "./entity-extractor.js";
import { GraphNavigator } from "./graph-navigator.js";
import { GraphRetriever } from "./graph-retriever.js";
import { GraphStore } from "./graph-store.js";
import { belongsTo, isRecord, validIdentity } from "./graph-values.js";
import { GraphWriter } from "./graph-writer.js";
import { HashEmbeddingProvider } from "./hash-embedding.js";
import { unavailable } from "./image-files.js";
import { toGraphNode, toMemoryEntry } from "./node-mapper.js";
import {
  resolveGraphOptions,
  type GraphMemoryOptions,
  type ResolvedGraphOptions,
} from "./options.js";
import type { GraphData } from "./graph-view-model.js";
import type { StoredEdge } from "./internal-types.js";
import type { GraphEdge, GraphNode, NodeType } from "./types.js";
import { MEMORY_GRAPH_OPENUI } from "./openui.js";

export interface GraphWriteInput {
  nodes: Array<{
    ref: string;
    type: string;
    label: string;
    attributes: Array<{ key: string; value: string }>;
    weight: number | null;
    factDate: string | null;
  }>;
  edges: Array<{
    sourceRef: string;
    targetRef: string;
    type: string;
    weight: number | null;
  }>;
}

export interface GraphWriteOutput {
  nodes: Array<{ ref: string; id: string; type: string; label: string }>;
  edges: Array<{ id?: string; sourceId: string; targetId: string; type: string }>;
}

const DOCS = `# memory_graph_write

Creates or updates durable, user-scoped entities (nodes) and explicit relationships (edges) in the graph memory. Reusing the same \`type\` and \`label\` updates the existing node instead of duplicating it; attributes are merged in as key/value facts.

## When to use
- The user asks you to remember something: a person, place, event, project, protocol, a preference, or how named entities are connected.
- Not for reading memory: use \`memory_retrieval\` to search, or the \`MemoryGraph\` chat component to show it.
- Do not store transient chat details or secrets (passwords, tokens) unless the user explicitly asks.

## Inputs
Every endpoint of an edge must be a node in the same call; edges point to nodes by \`ref\`.
- \`{"nodes": [{"ref": "anna", "type": "people", "label": "Anna", "attributes": [{"key": "role", "value": "designer"}], "weight": null, "factDate": null}], "edges": []}\`
- \`{"nodes": [{"ref": "v", "type": "people", "label": "Valentina", "attributes": [], "weight": null, "factDate": null}, {"ref": "a", "type": "people", "label": "Alex", "attributes": [], "weight": null, "factDate": null}], "edges": [{"sourceRef": "v", "targetRef": "a", "type": "friend-of", "weight": null}]}\`
Use canonical labels (full names as the user says them) so later writes hit the same node; set \`factDate\` (ISO-8601) when the fact has a date.

## Chat components
After answering "who is X" / "what do you know about Y" from memory, add \`MemoryGraph("X")\` to the answer so the user can explore it; it needs no tool call.

## Limits and failures
- A graph write needs an authenticated non-guest identity supplied by the host. Missing identity returns \`IDENTITY_REQUIRED\`.
- 1-25 nodes, up to 50 edges, up to 25 attributes per node; edge weight 0-1. Violations return \`VALIDATION_ERROR\` with the reason: fix the input and retry.
- \`GRAPH_WRITE_FAILED\` is retryable (storage error). Writes are idempotent for the same type and label.
`;

const graphWriteManifest: CapabilityManifest = {
  id: "memory.graph.write",
  version: "1.0.0",
  name: "memory_graph_write",
  description:
    "Create or update durable graph-memory entities and explicit relationships. Use this whenever the user asks you to remember a person, place, event, topic, protocol, or how named entities are connected. Include every endpoint in nodes and refer to it from edges by ref. Reusing the same type and label updates the existing user-scoped node instead of duplicating it.",
  inputSchema: {
    type: "object",
    properties: {
      nodes: {
        type: "array",
        minItems: 1,
        maxItems: 25,
        items: {
          type: "object",
          properties: {
            ref: {
              type: "string",
              description: "Short unique reference used by edges in this call.",
            },
            type: {
              type: "string",
              description: "Entity type such as people, place, event, topic, project, organization, or protocol.",
            },
            label: { type: "string", description: "Canonical entity name." },
            attributes: {
              type: "array",
              maxItems: 25,
              description: "Durable key/value facts about the entity; use an empty array when none are needed.",
              items: {
                type: "object",
                properties: {
                  key: { type: "string" },
                  value: { type: "string" },
                },
                required: ["key", "value"],
                additionalProperties: false,
              },
            },
            weight: {
              type: ["number", "null"],
              minimum: 0,
              description: "Optional importance weight, or null for the default.",
            },
            factDate: {
              type: ["string", "null"],
              description: "ISO-8601 date for when the fact was true, or null when unspecified.",
            },
          },
          required: ["ref", "type", "label", "attributes", "weight", "factDate"],
          additionalProperties: false,
        },
      },
      edges: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          properties: {
            sourceRef: { type: "string" },
            targetRef: { type: "string" },
            type: {
              type: "string",
              description: "Relationship such as knows, friend-of, participated-in, or related-to.",
            },
            weight: {
              type: ["number", "null"],
              minimum: 0,
              maximum: 1,
              description: "Optional relationship strength from 0 to 1, or null for the default.",
            },
          },
          required: ["sourceRef", "targetRef", "type", "weight"],
          additionalProperties: false,
        },
      },
    },
    required: ["nodes", "edges"],
    additionalProperties: false,
  },
  permissions: ["memory.write"],
  tags: ["memory", "graph", "write", "remember", "node", "relationship"],
  execution: { timeoutMs: 10_000, idempotent: true },
  examples: [
    {
      request: "Remember that Valentina is a friend of Alex, Martina, and Federico.",
      arguments: {
        nodes: [
          { ref: "valentina", type: "people", label: "Valentina", attributes: [], weight: null, factDate: null },
          { ref: "alex", type: "people", label: "Alex", attributes: [], weight: null, factDate: null },
          { ref: "martina", type: "people", label: "Martina", attributes: [], weight: null, factDate: null },
          { ref: "federico", type: "people", label: "Federico", attributes: [], weight: null, factDate: null },
        ],
        edges: [
          { sourceRef: "valentina", targetRef: "alex", type: "friend-of", weight: null },
          { sourceRef: "valentina", targetRef: "martina", type: "friend-of", weight: null },
          { sourceRef: "valentina", targetRef: "federico", type: "friend-of", weight: null },
        ],
      },
    },
  ],
};

// A provider can return distinct Database views onto the same namespace in this process.
const pendingWrites = new Map<string, Promise<void>>();
const SNAPSHOT_NODE_LIMIT = 2_000;

export class GraphMemory implements Memory, MemoryIndex, AssetLibraryProvider, Capability<GraphWriteInput, GraphWriteOutput> {
  readonly manifest = graphWriteManifest;
  private readonly config: ResolvedGraphOptions;
  private readonly navigator: GraphNavigator;
  private readonly ready: Promise<void>;
  private readonly retriever: GraphRetriever;
  private readonly store: GraphStore;
  private readonly writer: GraphWriter;
  private readonly namespace: string;
  private readonly ownerId?: string;
  private readonly collections = new Set<string>();

  constructor(options: GraphMemoryOptions) {
    this.config = resolveGraphOptions(options);
    this.namespace = options.database.namespace;

    if (validIdentity(options.ownerId)) this.ownerId = options.ownerId;

    const embedder = options.embeddingProvider ?? new HashEmbeddingProvider();
    const extractor = options.entityExtractor ?? new DefaultEntityExtractor();
    this.store = new GraphStore(
      options.database,
      options.vectorStore,
      this.config.maxEdgesPerNode,
      options.cwd,
      this.config.clock,
    );
    this.retriever = new GraphRetriever(this.store, embedder, this.config);
    this.writer = new GraphWriter(
      this.store,
      this.retriever,
      embedder,
      extractor,
      this.config,
    );
    this.navigator = new GraphNavigator(
      this.store,
      this.retriever,
      this.config.maxTraversalNodes,
      this.config.clock,
    );
    this.ready = this.store.initialize();
  }

  // A deletion or another write must not reassign an ID between the scope check and its update.
  private write<T>(operation: () => Promise<T>): Promise<T> {
    const previous = pendingWrites.get(this.namespace) ?? Promise.resolve();
    const result = previous.then(() => this.ready).then(operation);
    const release = () => {
      if (pendingWrites.get(this.namespace) === tail) pendingWrites.delete(this.namespace);
    };
    const tail = result.then(release, release);
    pendingWrites.set(this.namespace, tail);

    return result;
  }

  openAssets(input: AssetScope): AssetLibrary {
    const scope = checkedScope(input);
    this.collections.add(JSON.stringify([scope.ownerId, scope.namespace]));

    return createAssetLibrary(scope, this.store, this.writer, (operation) => this.write(operation));
  }

  remember(entry: MemoryEntry): Promise<void> {
    const input = structuredClone(entry);

    return this.write(() => {
      if (this.collections.has(JSON.stringify([input.userId, input.metadata?.namespace])) ||
          /^asset-[a-f0-9]{64}$/.test(input.id)) {
        throw new Error("Memory id is unavailable");
      }

      return this.writer.remember(input);
    });
  }

  get(id: string): Promise<MemoryEntry | undefined> {
    return this.write(async () => {
      const node = await this.store.node(id);

      if (!node) return;

      const entry = toMemoryEntry(
        { node, score: 1, depth: 0 },
        this.retriever.weight(node, this.config.clock()),
      );
      await this.retriever.recordAccess(node);

      return entry;
    });
  }

  async recall(query: MemoryQuery = {}): Promise<readonly MemoryEntry[]> {
    const filter = structuredClone(query);
    await this.ready;
    const ranked = await this.retriever.discover(filter);

    if (filter.reinforce !== false && ranked.length && this.config.accessBoost > 0) {
      await this.write(() => this.retriever.reinforce(ranked.map(({ node }) => node)));
    }

    const now = this.config.clock();

    return ranked.map((item) =>
      toMemoryEntry(item, this.retriever.weight(item.node, now)));
  }

  async reinforce(ids: readonly string[], userId: string): Promise<void> {
    if (!validIdentity(userId) || !Array.isArray(ids) || !ids.every(validText)) {
      throw new Error("Reinforcement requires an identified user and valid memory IDs");
    }

    const candidates = [...new Set(ids)].map((id) => ({ id, userId, sessionId: null }));

    if (!candidates.length || !this.config.accessBoost) return;

    await this.write(() => this.retriever.reinforce(candidates));
  }

  async associate(edge: MemoryAssociation): Promise<void> {
    const input = structuredClone(edge);

    if (!isRecord(input) || Object.keys(input).some((key) =>
      !["userId", "sourceId", "targetId", "type", "metadata"].includes(key))) {
      throw new Error("Invalid memory association");
    }

    const { userId, sourceId, targetId, type, metadata } = input;

    if ((metadata !== undefined && !isRecord(metadata)) || !validIdentity(userId, metadata)
      || !validText(sourceId) || !validText(targetId) || sourceId === targetId || !validText(type)) {
      throw new Error("Invalid memory association");
    }

    await this.write(() => this.writer.link({ sourceId, targetId, type: type.trim(), metadata }, userId));
  }

  forget(id: string): Promise<boolean> {
    return this.write(() => this.removeMemory(id));
  }

  private async removeMemory(id: string, userId?: string): Promise<boolean> {
    if (!validText(id)) return false;

    const node = await this.store.node(id);

    if (!node || (userId ? !belongsTo(node, userId) : protectedRecord(node))) return false;

    const children = await this.store.chunks(node);
    const ids = children.filter((child) => !userId || belongsTo(child, userId)).map((child) => child.id);

    return await this.store.removeNodes([...ids, id]) > 0;
  }

  clear(query: MemoryQuery = {}): Promise<number> {
    const filter = structuredClone(query);

    return this.write(() => this.clearMatching(filter));
  }

  private async clearMatching(query: MemoryQuery, inspector = false): Promise<number> {
    if (Object.keys(query).length === 0) {
      const nodes = await this.store.nodes();

      if (!nodes.some(protectedRecord)) return this.store.clear();

      return this.store.removeNodes(nodes.filter((node) => !protectedRecord(node)).map((node) => node.id));
    }

    if (query.userId !== undefined && Object.keys(query).length === 1) {
      if (!validIdentity(query.userId)) return 0;

      // The recall budget must never silently truncate a request to erase an entire user's data.
      const { userId } = query;
      const nodes = await this.store.nodes({ userId });

      const selected = nodes.filter((node) => belongsTo(node, userId) && (inspector || !protectedRecord(node)));

      return this.store.removeNodes(selected.map((node) => node.id));
    }

    const ranked = await this.retriever.discover(
      { ...query, limit: Number.MAX_SAFE_INTEGER },
      false,
    );
    const roots = ranked.filter(({ depth, node }) => depth === 0 && !protectedRecord(node)).map(({ node }) => node);
    const targets = new Set(roots.map(({ id }) => id));

    for (const root of roots) {
      for (const child of await this.store.chunks(root)) targets.add(child.id);
    }

    return this.store.removeNodes(targets);
  }

  upsertNode(input: GraphNode): Promise<GraphNode> {
    const node = structuredClone(input);

    return this.write(() => this.writer.upsertNode(node));
  }

  link(edge: GraphEdge): Promise<GraphEdge> {
    const input = structuredClone(edge);

    return this.write(() => this.writer.link(input));
  }

  async neighbors(
    id: string,
    depth = 1,
  ): Promise<readonly GraphNode[]> {
    await this.ready;
    return this.navigator.neighbors(id, depth);
  }

  async listNodes(query: { type?: NodeType; userId?: string; excludeType?: string } = {}): Promise<readonly GraphNode[]> {
    const { type, userId, excludeType } = query;

    if (userId !== undefined && !validIdentity(userId)) return [];

    await this.ready;
    const now = this.config.clock();
    const nodes = await this.store.nodes({ type, userId, excludeType });

    return nodes
      .filter((node) =>
        (!type || node.type === type) && node.type !== excludeType &&
        (userId === undefined || belongsTo(node, userId)))
      .map((node) => toGraphNode(node, this.retriever.weight(node, now)));
  }

  async execute(
    input: GraphWriteInput,
    context: CapabilityExecutionContext,
  ): Promise<CapabilityResult<GraphWriteOutput>> {
    if (context.signal?.aborted) {
      return graphWriteFailure("GRAPH_WRITE_ABORTED", "Graph memory write was aborted", true);
    }

    const { userId, sessionId, metadata: origin, signal } = context;
    if (!validIdentity(userId, origin)) {
      return graphWriteFailure("IDENTITY_REQUIRED", "Graph writes require an identified, non-guest user");
    }

    if (!isRecord(input) || Object.keys(input).some((key) => key !== "nodes" && key !== "edges")) {
      return graphWriteFailure("VALIDATION_ERROR", "Expected only nodes and edges");
    }

    if (!Array.isArray(input?.nodes) || input.nodes.length === 0 || input.nodes.length > 25) {
      return graphWriteFailure("VALIDATION_ERROR", "Input 'nodes' must contain between 1 and 25 nodes");
    }

    if (!Array.isArray(input.edges) || input.edges.length > 50) {
      return graphWriteFailure("VALIDATION_ERROR", "Input 'edges' must contain at most 50 relationships");
    }

    const refs = new Set<string>();
    for (const node of input.nodes) {
      if (!isRecord(node) || "id" in node || "userId" in node || "sessionId" in node) {
        return graphWriteFailure("VALIDATION_ERROR", "Nodes may only be identified by ref, type and label");
      }

      if ("images" in node && node.images !== null) {
        return graphWriteFailure("VALIDATION_ERROR", "Attach images through the owner's graph inspector");
      }

      if (!validText(node.ref) || !validText(node.type) || !validText(node.label)) {
        return graphWriteFailure("VALIDATION_ERROR", "Every node requires a non-empty ref, type, and label");
      }

      const ref = node.ref.trim();
      if (refs.has(ref)) {
        return graphWriteFailure("VALIDATION_ERROR", `Duplicate node ref: ${ref}`);
      }

      refs.add(ref);

      if (!Array.isArray(node.attributes) || node.attributes.length > 25 ||
        node.attributes.some((attribute) => !isRecord(attribute) || !validText(attribute.key) || typeof attribute.value !== "string")) {
        return graphWriteFailure("VALIDATION_ERROR", `Node '${ref}' attributes must contain at most 25 non-empty string key/value pairs`);
      }

      if (node.factDate !== null && !validDate(node.factDate)) {
        return graphWriteFailure("VALIDATION_ERROR", `Node '${ref}' factDate must be a valid ISO-8601 date or null`);
      }

      if (node.weight !== null && (!Number.isFinite(node.weight) || node.weight < 0)) {
        return graphWriteFailure("VALIDATION_ERROR", `Node '${ref}' weight must be a non-negative number or null`);
      }
    }

    for (const edge of input.edges) {
      if (!isRecord(edge) || "id" in edge || "sourceId" in edge || "targetId" in edge) {
        return graphWriteFailure("VALIDATION_ERROR", "Relationships must identify nodes by ref");
      }

      if (!refs.has(edge.sourceRef) || !refs.has(edge.targetRef)) {
        return graphWriteFailure("VALIDATION_ERROR", `Relationship endpoints must reference nodes in this call: ${edge.sourceRef} -> ${edge.targetRef}`);
      }

      if (!validText(edge.type)) {
        return graphWriteFailure("VALIDATION_ERROR", "Every relationship requires a non-empty type");
      }

      if (edge.weight !== null && (!Number.isFinite(edge.weight) || edge.weight < 0 || edge.weight > 1)) {
        return graphWriteFailure("VALIDATION_ERROR", `Relationship weight must be between 0 and 1 or null: ${edge.sourceRef} -> ${edge.targetRef}`);
      }
    }

    const metadata = {
      namespace: "user-memory",
      sourceChannel: origin?.channel,
      sourceMessageId: origin?.inputMessageId,
    };
    const request = structuredClone(input);

    return this.write(async () => {
      if (signal?.aborted) {
        return graphWriteFailure("GRAPH_WRITE_ABORTED", "Graph memory write was aborted", true);
      }

      const nodes: GraphWriteOutput["nodes"] = [];
      const ids = new Map<string, string>();
      for (const inputNode of request.nodes) {
        const ref = inputNode.ref.trim();
        const node = await this.writer.upsertNode({
          id: "",
          type: inputNode.type.trim(),
          label: inputNode.label.trim(),
          data: Object.fromEntries(inputNode.attributes.map(({ key, value }) => [key.trim(), value])),
          ...(inputNode.weight === null ? {} : { weight: inputNode.weight }),
          ...(inputNode.factDate === null ? {} : { factDate: new Date(inputNode.factDate) }),
          userId,
          sessionId,
          kind: "semantic",
          metadata,
        });
        ids.set(ref, node.id);
        nodes.push({ ref, id: node.id, type: node.type, label: node.label });
      }

      const edges: GraphWriteOutput["edges"] = [];
      for (const inputEdge of request.edges) {
        const edge = await this.writer.link({
          sourceId: ids.get(inputEdge.sourceRef)!,
          targetId: ids.get(inputEdge.targetRef)!,
          type: inputEdge.type.trim(),
          ...(inputEdge.weight === null ? {} : { weight: inputEdge.weight }),
          metadata,
        });
        edges.push({ id: edge.id, sourceId: edge.sourceId, targetId: edge.targetId, type: edge.type });
      }

      return { success: true as const, data: { nodes, edges } };
    }).catch(() => graphWriteFailure("GRAPH_WRITE_FAILED", "Graph memory write failed", true));
  }

  uiComponents() {
    return [MEMORY_GRAPH_OPENUI];
  }

  docs(): string {
    return DOCS;
  }

  async microfrontendData(): Promise<GraphData> {
    const userId = this.ownerId;

    if (!userId) {
      return {
        available: false,
        nodes: [],
        edges: [],
        totalNodes: 0,
        totalEdges: 0,
        nodeLimit: SNAPSHOT_NODE_LIMIT,
      };
    }

    const refresh = () => this.write(() => this.graphSnapshot(userId));
    const images = this.store.images;
    const imageRequest = <T>(operation: () => Promise<T>) => this.write(operation).catch(unavailable);

    return {
      ...await refresh(),
      queries: {
        images: (nodeId) => imageRequest(() => images.list(nodeId, userId)),
        image: (id) => imageRequest(() => images.read(id, userId)),
      },
      actions: {
        refresh,
        addImage: (input) => {
          const request = structuredClone(input);

          return imageRequest(() => images.add(request, userId));
        },
        updateImage: (input) => {
          const request = structuredClone(input);

          return imageRequest(() => images.update(request, userId));
        },
        removeImage: (id) => imageRequest(() => images.remove(id, userId)),
        forget: async (id) => {
          const removed = await this.write(() => this.removeMemory(id, userId));

          if (!removed) {
            throw new Error("Memory unavailable");
          }

          return refresh();
        },
        clear: async (...args: unknown[]) => {
          if (args.length) {
            throw new Error("Clear does not accept a user selection");
          }

          await this.write(() => this.clearMatching({ userId }, true));

          return refresh();
        },
        remember: async (input) => {
          if (!isRecord(input) || !validText(input.content) || Object.keys(input).some((key) => key !== "content")) {
            throw new Error("Supply only memory content");
          }

          await this.remember({
            id: `memory-${randomUUID()}`,
            kind: "semantic",
            content: input.content.trim(),
            createdAt: this.config.clock(),
            userId,
          });

          return refresh();
        },
      },
    };
  }

  private async graphSnapshot(userId: string): Promise<GraphData> {
    const storedNodes = (await this.store.nodes({ userId })).filter((node) => belongsTo(node, userId));
    const now = this.config.clock();
    const nodes = storedNodes
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .slice(0, SNAPSHOT_NODE_LIMIT)
      .map((node) => ({
        id: node.id,
        type: node.type,
        label: node.label,
        kind: node.kind ?? undefined,
        weight: this.retriever.weight(node, now),
        userId: node.userId ?? undefined,
        sessionId: node.sessionId ?? undefined,
        createdAt: node.createdAt.toISOString(),
        addedMemoryDate: (node.entry?.addedMemoryDate
          ? new Date(node.entry.addedMemoryDate)
          : node.createdAt).toISOString(),
        factDate: node.entry?.factDate
          ? new Date(node.entry.factDate).toISOString()
          : undefined,
      }));
    const owned = new Set(storedNodes.map(({ id }) => id));
    const visible = new Set(nodes.map(({ id }) => id));
    const links: StoredEdge[] = [];
    let totalEdges = 0;

    // Legacy edges have no owner column. Check both endpoints before even counting a relationship.
    for (const sourceId of owned) {
      for (const edge of await this.store.outgoing(sourceId)) {
        if (edge.sourceId !== sourceId || !owned.has(edge.targetId) || !validIdentity(userId, edge.metadata)) continue;

        totalEdges++;

        if (visible.has(sourceId) && visible.has(edge.targetId)) links.push(edge);
      }
    }

    const edges = links
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())
      .slice(0, 5_000)
      .map(({ id, sourceId, targetId, type, weight }) => ({ id, sourceId, targetId, type, weight }));
    return {
      nodes,
      edges,
      available: true,
      totalNodes: storedNodes.length,
      totalEdges,
      nodeLimit: SNAPSHOT_NODE_LIMIT,
    };
  }
}

function validText(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim()) && !value.includes("\0");
}

function validDate(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0 && !Number.isNaN(Date.parse(value));
}

function graphWriteFailure(
  code: string,
  message: string,
  retryable = false,
): CapabilityResult<never> {
  return { success: false, error: { code, message, retryable } };
}
