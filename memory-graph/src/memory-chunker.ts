import type { MemoryEntry } from "@plaios/core/domain";
import { belongsTo, labelFor, normalizedTokens, sameScope } from "./graph-values.js";
import type { StoredNode } from "./internal-types.js";
import type { ResolvedGraphOptions } from "./options.js";
import { MemoryNodeType, type EntityMention } from "./types.js";

export const CHUNK_THRESHOLD_CHARS = 1_200;
export const CHUNK_TARGET_CHARS = 700;
export const CHUNK_EDGE = "part-of";

export function isChunkedParent(node: StoredNode): boolean {
  const metadata = node.entry?.metadata ?? node.metadata;

  return Boolean(node.entry && Number(metadata.chunkCount) > 0 && metadata.chunkOf === undefined);
}

/** A matching ID alone is insufficient to adopt or delete an existing row. */
export function isChunkOf(node: StoredNode, parent: StoredNode): boolean {
  if (!node.entry || !parent.entry || !sameScope(node, parent)) return false;

  if (!sameScope(node, node.entry) || !sameScope(parent, parent.entry)) return false;

  if (parent.userId !== null && (!belongsTo(parent, parent.userId) || !belongsTo(node, parent.userId))) return false;

  const metadata = node.entry?.metadata;
  const index = metadata?.chunkIndex;

  return metadata?.chunkOf === parent.id
    && typeof index === "number" && Number.isSafeInteger(index) && index >= 0
    && node.id === chunkId(parent.id, index);
}

function chunkId(parentId: string, index: number): string {
  return `${parentId}#chunk-${index + 1}`;
}

/** Prefer a paragraph, sentence or word boundary. Bound even unpunctuated text and long URLs. */
export function splitIntoChunks(text: string, target = CHUNK_TARGET_CHARS): string[] {
  if (!Number.isSafeInteger(target) || target <= 0) {
    throw new Error("Chunk size must be a positive integer");
  }

  const chunks: string[] = [];
  let start = 0;

  while (start < text.length) {
    let end = start + target;

    if (text.length - start <= target * 4 / 3) {
      end = text.length;
    } else {
      const window = text.slice(start, end + 1);
      const boundary = boundaryIn(window);

      if (boundary > 0) end = start + boundary;

      // A hard cut must never split a UTF-16 surrogate pair.
      if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end++;
    }

    const chunk = text.slice(start, end).trim();

    if (chunk) chunks.push(chunk);

    start = end;

    while (start < text.length && /\s/u.test(text[start]!)) start++;
  }

  return chunks;
}

function boundaryIn(window: string): number {
  const minimum = window.length / 3;

  for (const separator of [/\n/gu, /(?<=[.!?…])\s/gu, /(?<=[,;])\s/gu, /\s/gu]) {
    let last = 0;

    for (const match of window.matchAll(separator)) last = match.index;

    if (last >= minimum) return last;
  }

  return 0;
}

export function chunksFor(
  entry: MemoryEntry,
  mentions: readonly EntityMention[],
  options: Pick<ResolvedGraphOptions, "chunkThresholdChars" | "chunkTargetChars">,
): MemoryEntry[] {
  if (entry.kind === "working" || typeof entry.content !== "string"
    || entry.content.length <= options.chunkThresholdChars || entry.metadata?.chunkOf !== undefined) return [];

  const pieces = splitIntoChunks(entry.content, options.chunkTargetChars);

  if (pieces.length < 2) return [];

  const people = mentions.filter(({ type }) => type === MemoryNodeType.Person).map(({ name }) => name);
  const labels = entry.metadata?.entityLabels;

  if (Array.isArray(labels)) people.push(...labels.filter((name): name is string => typeof name === "string"));

  const names = [...new Set(people)];
  const title = entry.metadata?.title ?? entry.metadata?.narrativeArc ?? labelFor(entry.content).slice(0, 60);
  const base = typeof title === "string" && title.trim() ? title.trim() : "Ricordo";

  return pieces.map((content, index) => {
    const words = new Set(normalizedTokens(content));

    return {
      ...entry,
      id: chunkId(entry.id, index),
      content,
      metadata: {
        ...entry.metadata,
        chunkOf: entry.id,
        chunkIndex: index,
        chunkCount: pieces.length,
        title: `${base} (parte ${index + 1}/${pieces.length})`,
        people: names.filter((name) => {
          const first = normalizedTokens(name)[0];

          return first && first.length >= 3 && words.has(first);
        }),
      },
    };
  });
}
