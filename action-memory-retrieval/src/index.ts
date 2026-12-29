import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityManifest,
  CapabilityResult,
  Memory,
  MemoryEntry,
  MemoryKind,
} from "@plaios/core/domain";

export interface MemoryRetrievalInput {
  query: string;
  limit: number | null;
  kinds: Array<"semantic" | "episodic" | "procedural"> | null;
}

export interface MemoryRetrievalResultItem {
  id: string;
  kind: MemoryKind;
  content: unknown;
  addedMemoryDate: string;
  factDate?: string;
  importance?: number;
  graphType?: unknown;
  graphScore?: unknown;
  graphDepth?: unknown;
  relatedVia?: unknown;
}

export interface MemoryRetrievalOutput {
  query: string;
  count: number;
  results: MemoryRetrievalResultItem[];
}

export interface MemoryRetrievalCapabilityOptions {
  memory: Memory;
  defaultLimit?: number;
  maxLimit?: number;
}

const durableKinds: readonly MemoryKind[] = [
  "semantic",
  "episodic",
  "procedural",
];

const DOCS = `# memory_retrieval

Searches the user's persistent graph memory with a focused query during the current response. Results include content, kind, dates (\`addedMemoryDate\`, \`factDate\`), importance and graph scoring/relation metadata; when the memory supports it, the hits are linked to the current input message for provenance.

## When to use
- The memory context injected at the start is missing, ambiguous or too shallow for the question ("what did I tell you about Alessia's trip?").
- Call it several times with different focused queries (names, places, synonyms, Italian and English) before saying you don't know.
- Not for saving facts: use \`memory_graph_write\`. To show a person or topic visually, the \`MemoryGraph\` chat component is enough.

## Inputs
- \`{"query": "Alessia terza stagione eventi", "limit": null, "kinds": null}\`
- \`{"query": "procedura backup server", "limit": 10, "kinds": ["procedural"]}\`
Write keyword-dense queries about the missing piece, not the whole user question. \`kinds\`: semantic (facts), episodic (events), procedural (how-tos); null searches all.

## Limits and failures
- Guest and anonymous sessions cannot read personal memory. Never pass an identity in the tool arguments.
- Results are scoped to the current user; \`limit\` is clamped to the configured maximum (default 20, max 50). Timeout 10s.
- An empty \`results\` list means nothing relevant is stored: say so instead of guessing.
- Prefer \`factDate\` over \`addedMemoryDate\` when reasoning about when something happened.
- \`MEMORY_RETRIEVAL_FAILED\` is retryable.
`;

const manifest: CapabilityManifest = {
  id: "memory.retrieval",
  version: "1.0.0",
  name: "memory_retrieval",
  description:
    "Search persistent graph memory during the current response. Use focused follow-up queries when the initial context is incomplete, ambiguous, or needs more detail. You may call it multiple times with different queries before answering.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "A focused natural-language query for the missing information.",
      },
      limit: {
        type: ["integer", "null"],
        minimum: 1,
        maximum: 50,
        description: "Number of results, or null to use the configured default.",
      },
      kinds: {
        type: ["array", "null"],
        items: {
          type: "string",
          enum: durableKinds,
        },
        description: "Durable memory kinds to search, or null for all kinds.",
      },
    },
    required: ["query", "limit", "kinds"],
    additionalProperties: false,
  },
  permissions: ["memory.read"],
  tags: ["memory", "retrieval", "graph", "search"],
  execution: { timeoutMs: 10_000, idempotent: true },
  examples: [
    {
      request: "Find more details about Alessia and the third season",
      arguments: {
        query: "Alessia terza stagione eventi relazione",
        limit: 20,
        kinds: ["semantic", "episodic"],
      },
    },
  ],
};

export class MemoryRetrievalCapability
  implements Capability<MemoryRetrievalInput, MemoryRetrievalOutput>
{
  readonly manifest = manifest;

  private readonly memory: Memory;
  private readonly defaultLimit: number;
  private readonly maxLimit: number;

  constructor(options: MemoryRetrievalCapabilityOptions) {
    if (!options.memory) throw new Error("MemoryRetrievalCapability requires memory");
    this.memory = options.memory;
    this.maxLimit = normalizeLimit(options.maxLimit, 50, 100);
    this.defaultLimit = normalizeLimit(
      options.defaultLimit,
      20,
      this.maxLimit,
    );
  }

  uiComponents() {
    return [];
  }

  docs(): string {
    return DOCS;
  }

  microfrontendData() {
    return {
      provider: this.memory.constructor.name,
      defaultLimit: this.defaultLimit,
      maxLimit: this.maxLimit,
      durableKinds,
    };
  }

  async execute(
    input: MemoryRetrievalInput,
    context: CapabilityExecutionContext,
  ): Promise<CapabilityResult<MemoryRetrievalOutput>> {
    const userId = context?.userId;

    if (!context || ("guest" in context && context.guest) || context.metadata?.guest || context.metadata?.anonymous ||
        typeof userId !== "string" || !userId || userId.trim() !== userId ||
        /\p{Cc}|\p{Cf}/u.test(userId) || /^(?:guest|anon|anonymous|unknown)$|^plaios-session:/i.test(userId)) {
      return failure("IDENTITY_REQUIRED", "Memory retrieval requires an identified user.");
    }

    if (!input || Object.keys(input).some((key) => !["query", "limit", "kinds"].includes(key))) {
      return failure("VALIDATION_ERROR", "Use only query, limit and kinds.");
    }

    if (input.kinds != null && (!Array.isArray(input.kinds) || input.kinds.some((kind) => !durableKinds.includes(kind)))) {
      return failure("VALIDATION_ERROR", "Only durable memory kinds can be searched.");
    }

    const query = typeof input.query === "string" && input.query.trim();

    if (!query) return failure("VALIDATION_ERROR", "Input 'query' is required");

    if (context.signal?.aborted) {
      return failure("RETRIEVAL_ABORTED", "Memory retrieval was aborted", true);
    }

    const limit = normalizeLimit(input.limit, this.defaultLimit, this.maxLimit);
    const kinds: readonly MemoryKind[] = input.kinds?.length ? [...new Set(input.kinds)] : durableKinds;

    try {
      const hits = await this.memory.recall({ text: query, kinds, userId, limit });
      const entries = hits.filter((entry) => belongsTo(entry, userId) && kinds.includes(entry.kind)).slice(0, limit);

      await linkResults(this.memory, entries, context, query);

      return {
        success: true,
        data: {
          query,
          count: entries.length,
          results: entries.map(toResultItem),
        },
      };
    } catch {
      return failure("MEMORY_RETRIEVAL_FAILED", "Memory retrieval failed.", true);
    }
  }
}

function toResultItem(entry: MemoryEntry): MemoryRetrievalResultItem {
  return {
    id: entry.id,
    kind: entry.kind,
    content: entry.content,
    addedMemoryDate: toIsoDate(entry.addedMemoryDate ?? entry.createdAt),
    ...(entry.factDate ? { factDate: toIsoDate(entry.factDate) } : {}),
    importance: entry.importance,
    graphType: entry.metadata?.graphNodeType,
    graphScore: entry.metadata?.graphScore,
    graphDepth: entry.metadata?.graphDepth,
    relatedVia: entry.metadata?.graphRelatedVia,
  };
}

function toIsoDate(value: Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "unknown" : date.toISOString();
}

function normalizeLimit(
  value: number | null | undefined,
  fallback: number,
  maximum: number,
): number {
  if (value == null || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(1, Math.trunc(value)));
}

function belongsTo(entry: MemoryEntry, userId: string): boolean {
  return entry.userId === userId && !entry.metadata?.guest && !entry.metadata?.anonymous;
}

async function linkResults(
  memory: Memory,
  entries: readonly MemoryEntry[],
  context: CapabilityExecutionContext,
  query: string,
): Promise<void> {
  const associate = memory.associate?.bind(memory);
  if (!entries.length || !associate) return;

  const { userId, sessionId } = context;
  const inputMessageId = context.metadata?.inputMessageId;
  const channel = context.metadata?.channel;

  if (!userId || !sessionId || typeof inputMessageId !== "string" || !inputMessageId ||
      typeof channel !== "string" || !channel) return;

  // Message IDs can collide across channels. Resolve provenance within this user's turn.
  const metadata = { namespace: "chat-history", role: "user", sourceMessageId: inputMessageId, channel };
  const candidates = await memory.recall({
    userId,
    sessionId,
    kinds: ["working"],
    metadata,
    limit: 1,
    order: "newest",
  });
  const source = candidates.find((candidate) =>
    belongsTo(candidate, userId) && candidate.kind === "working" && candidate.sessionId === sessionId &&
    Object.entries(metadata).every(([key, value]) => candidate.metadata?.[key] === value)
  );

  if (!source) return;

  await Promise.all(entries.map((entry, rank) => associate({
    userId,
    sourceId: source.id,
    targetId: entry.id,
    type: "tool-retrieved-context",
    metadata: {
      callId: context.callId,
      query,
      rank,
      score: entry.metadata?.graphScore,
    },
  })));
}

function failure(
  code: string,
  message: string,
  retryable = false,
): CapabilityResult<never> {
  return {
    success: false,
    error: { code, message, retryable },
  };
}
