import type { Database } from "@plaios/core/domain";
import { CHUNK_TARGET_CHARS, CHUNK_THRESHOLD_CHARS } from "./memory-chunker.js";
import type {
  EmbeddingProvider,
  EntityExtractor,
  VectorStore,
} from "./types.js";

const DAY = 86_400_000;

export interface GraphMemoryOptions {
  database: Database;
  /** Supplied by the host for the graph dashboard. Never accepted from browser input. */
  ownerId?: string;
  /** Trusted project root supplied by the host. Node images use one fixed subdirectory. */
  cwd?: string;
  embeddingProvider?: EmbeddingProvider;
  vectorStore?: VectorStore;
  entityExtractor?: EntityExtractor;
  /** Weight added whenever get/recall returns a node. */
  accessBoost?: number;
  /** Time for an unaccessed weight to halve. Defaults to 30 days. */
  halfLifeMs?: number;
  traversalDepth?: number;
  traversalDiscount?: number;
  seedLimit?: number;
  /** Maximum nodes scanned by the dependency-free vector fallback. */
  fallbackScanLimit?: number;
  /** Hard traversal budget protecting recall from high-degree or cyclic graphs. */
  maxTraversalNodes?: number;
  /** Maximum incident edges considered for each expanded node. */
  maxEdgesPerNode?: number;
  /** Minimum cosine score accepted as a vector seed. */
  minimumVectorSimilarity?: number;
  /** Memories longer than this (characters) are also stored as chunks. Defaults to 1200. */
  chunkThresholdChars?: number;
  /** Target chunk size in characters. Defaults to 700. */
  chunkTargetChars?: number;
  /** Vote of the vector channel in hybrid fusion: 1 with an injected embedder, 0.35 with the hash fallback. */
  vectorChannelWeight?: number;
  now?: () => Date;
}

export interface ResolvedGraphOptions {
  accessBoost: number;
  chunkThresholdChars: number;
  chunkTargetChars: number;
  vectorChannelWeight: number;
  clock: () => Date;
  fallbackScanLimit: number;
  halfLifeMs: number;
  maxEdgesPerNode: number;
  maxTraversalNodes: number;
  minimumVectorSimilarity: number;
  seedLimit: number;
  traversalDepth: number;
  traversalDiscount: number;
}

export function resolveGraphOptions(
  options: GraphMemoryOptions,
): ResolvedGraphOptions {
  if (!options.database) {
    throw new Error("GraphMemory requires a scoped database");
  }

  return {
    accessBoost: nonNegative(options.accessBoost ?? 0.1, "accessBoost"),
    chunkThresholdChars: positiveInteger(options.chunkThresholdChars ?? CHUNK_THRESHOLD_CHARS, "chunkThresholdChars"),
    chunkTargetChars: positiveInteger(options.chunkTargetChars ?? CHUNK_TARGET_CHARS, "chunkTargetChars"),
    clock: options.now ?? (() => new Date()),
    fallbackScanLimit: positiveInteger(
      options.fallbackScanLimit ?? 5_000,
      "fallbackScanLimit",
    ),
    halfLifeMs: positive(options.halfLifeMs ?? 30 * DAY, "halfLifeMs"),
    maxEdgesPerNode: positiveInteger(
      options.maxEdgesPerNode ?? 100,
      "maxEdgesPerNode",
    ),
    maxTraversalNodes: positiveInteger(
      options.maxTraversalNodes ?? 250,
      "maxTraversalNodes",
    ),
    minimumVectorSimilarity: bounded(
      options.minimumVectorSimilarity ?? 0.12,
      "minimumVectorSimilarity",
    ),
    seedLimit: Math.max(1, Math.floor(options.seedLimit ?? 24)),
    traversalDepth: Math.max(0, Math.floor(options.traversalDepth ?? 2)),
    traversalDiscount: bounded(
      options.traversalDiscount ?? 0.72,
      "traversalDiscount",
    ),
    // The built-in hash embedding only counts shared tokens, and long texts collide with
    // every query: its channel gets a smaller vote than exact and lexical matches.
    vectorChannelWeight: bounded(
      options.vectorChannelWeight ?? (options.embeddingProvider ? 1 : 0.35),
      "vectorChannelWeight",
    ),
  };
}

export function nonNegative(value: number, name: string): number {
  if (Number.isFinite(value) && value >= 0) return value;
  throw new Error(`${name} must be a finite number >= 0`);
}

function positive(value: number, name: string): number {
  if (Number.isFinite(value) && value > 0) return value;
  throw new Error(`${name} must be a finite number > 0`);
}

function positiveInteger(value: number, name: string): number {
  if (Number.isInteger(value) && value > 0) return value;
  throw new Error(`${name} must be an integer > 0`);
}

export function bounded(value: number, name: string): number {
  if (Number.isFinite(value) && value >= 0 && value <= 1) return value;
  throw new Error(`${name} must be between 0 and 1`);
}
