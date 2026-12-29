import { createHash } from "node:crypto";
import type { MemoryEntry } from "@plaios/core/domain";
import type { StoredNode } from "./internal-types.js";
import type { EdgeType, NodeType } from "./types.js";

interface GraphIdentity {
  userId?: string | null;
  sessionId?: string | null;
}

export function validIdentity(userId: unknown, metadata?: Readonly<Record<string, unknown>>): userId is string {
  return typeof userId === "string" && Boolean(userId) && userId.trim() === userId
    && !/[\p{Cc}\p{Cf}]/u.test(userId) && !/^(?:guest|anon|anonymous|unknown)$|^plaios-session:/i.test(userId)
    && !metadata?.guest && !metadata?.anonymous
    && (metadata?.userId === undefined || metadata.userId === userId)
    && (metadata?.ownerId === undefined || metadata.ownerId === userId);
}

export function belongsTo(node: StoredNode, userId: string): boolean {
  return node.userId === userId && validIdentity(userId, node.metadata)
    && (!node.entry || (node.entry.userId === userId && validIdentity(userId, node.entry.metadata)));
}

export function sameScope(left: GraphIdentity, right: GraphIdentity): boolean {
  if (left.userId != null || right.userId != null) return left.userId === right.userId;

  return (left.sessionId ?? null) === (right.sessionId ?? null);
}

export function entityKeys(type: NodeType, label: string, scope: GraphIdentity) {
  const { userId, sessionId } = scope;
  const name = normalize(label);

  return {
    legacy: hashedId("entity", `${userId ?? sessionId ?? "global"}\0${type}\0${name}`),
    scoped: hashedId("entity", JSON.stringify([userId ?? null, userId ? null : sessionId ?? null, type, name])),
  };
}

export function edgeId(
  sourceId: string,
  type: EdgeType,
  targetId: string,
): string {
  return hashedId("edge", `${sourceId}\0${type}\0${targetId}`);
}

export function searchableText(
  type: NodeType,
  label: string,
  data: unknown,
  metadata?: Readonly<Record<string, unknown>>,
): string {
  return `${type} ${label} ${safeJson(data)} ${safeJson(metadata ?? {})}`;
}

export function labelFor(content: unknown): string {
  const value = typeof content === "string" ? content : safeJson(content);
  return value.slice(0, 160);
}

export function cloneEntry(entry: MemoryEntry): MemoryEntry {
  return {
    ...entry,
    createdAt: new Date(entry.createdAt),
    addedMemoryDate: entry.addedMemoryDate
      ? new Date(entry.addedMemoryDate)
      : undefined,
    factDate: entry.factDate ? new Date(entry.factDate) : undefined,
    updatedAt: entry.updatedAt ? new Date(entry.updatedAt) : undefined,
    metadata: { ...entry.metadata },
  };
}

export function cosine(
  left: readonly number[],
  right: readonly number[],
): number {
  if (left.length === 0 || left.length !== right.length) return 0;

  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index]! * right[index]!;
    leftNorm += left[index]! ** 2;
    rightNorm += right[index]! ** 2;
  }
  if (!leftNorm || !rightNorm) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

const TAG_CREDIT = 0.5;
const PREFIX_MIN_LENGTH = 4;
const PREFIX_CREDIT = 0.5;
const LENGTH_PIVOT_TOKENS = 150;

interface LexicalMatch {
  exact: number;
  credits: number[];
  lengthFactor: number;
}

/** Record only the query-term matches. A full vocabulary per candidate would multiply memory use. */
export function matchTerms(terms: readonly string[], value: string, tags = ""): LexicalMatch {
  const tokens = normalizedTokens(value);
  const words = new Set(tokens);
  const labels = new Set(normalizedTokens(tags));
  const credits = terms.map((term) => termCredit(term, words) || TAG_CREDIT * termCredit(term, labels));
  const lengthFactor = tokens.length <= LENGTH_PIVOT_TOKENS
    ? 1
    : 1 / (1 + 0.5 * Math.log2(tokens.length / LENGTH_PIVOT_TOKENS));
  let exact = 0;

  if (terms.length === 1) {
    exact = words.has(terms[0]!) ? 1 : labels.has(terms[0]!) ? TAG_CREDIT : 0;
  } else if (terms.length && credits.every((credit) => credit === 1)) {
    exact = tokens.some((_, index) => terms.every((term, offset) => tokens[index + offset] === term)) ? 1 : 0;
  }

  return { exact, credits, lengthFactor };
}

/** Normalize inverse document frequencies once for this scoped candidate set. */
export function termWeights(matches: readonly LexicalMatch[]): number[] {
  const counts = matches[0]?.credits.map(() => 0) ?? [];

  if (counts.length <= 1) return counts.map(() => 1);

  for (const { credits } of matches) {
    credits.forEach((credit, index) => {
      if (credit > 0) counts[index]!++;
    });
  }

  const weights = counts.map((count) => Math.log1p(matches.length / (1 + count)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);

  return weights.map((weight) => weight / total);
}

export function lexicalScore(match: LexicalMatch, weights: readonly number[]): number {
  const credit = match.credits.reduce((sum, score, index) => sum + weights[index]! * score, 0);

  return credit * match.lengthFactor;
}

export function hybridLexicalScores(query: string, value: string, tags = "") {
  const match = matchTerms(searchTerms(query), value, tags);

  return { exact: match.exact, lexical: lexicalScore(match, termWeights([match])) };
}

function termCredit(term: string, words: ReadonlySet<string>): number {
  if (words.has(term)) return 1;

  if (term.length < PREFIX_MIN_LENGTH) return 0;

  for (const word of words) {
    if (word.startsWith(term)) return PREFIX_CREDIT;
  }

  return 0;
}

export function searchTerms(value: string): string[] {
  const tokens = normalizedTokens(value).filter((token) =>
    (token.length >= 3 || SHORT_SEARCH_TERMS.has(token)) &&
    !SEARCH_STOPWORDS.has(token)
  );
  return [...new Set(tokens)].slice(0, 12);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : { value };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

// Apostrophes split Italian elisions: "dell'Einaudi" -> "dell", "einaudi".
export function normalizedTokens(value: string): string[] {
  return value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
}

const SHORT_SEARCH_TERMS = new Set(["ai", "ia"]);

// Kept deliberately small and deterministic. These are transport/prompt words
// and common Italian/English question words, not domain vocabulary.
const SEARCH_STOPWORDS = new Set([
  "a", "about", "al", "alla", "alle", "an", "and", "are", "as",
  "at", "be", "by", "can", "che", "chi", "come", "con", "conversation",
  "cosa", "da", "dal", "dalla", "dei", "del", "della", "delle", "di",
  "do", "does", "dove", "e", "for", "fra", "from", "gli", "ha", "hai",
  "hanno", "have", "ho", "how", "i", "il", "in", "is", "it", "la",
  "le", "lo", "ma", "nel", "nella", "nei", "no", "non", "of", "on",
  "openrouter", "or", "per", "perche", "perché", "posso", "puoi", "sai",
  "sei", "sono", "su", "supplied", "the", "through", "to", "tra", "un",
  "una", "uno", "user", "was", "what", "when", "where", "which", "who",
  "why", "with", "would",
  // Italian articulated prepositions, possessives and request verbs.
  "agli", "allo", "col", "coi", "degli", "dello", "negli", "nelle",
  "nello", "sugli", "sui", "sul", "sulla", "sulle", "sullo", "mio", "mia",
  "miei", "mie", "tuo", "tua", "tuoi", "tue", "suo", "sua", "suoi", "sue",
  "dirmi", "dimmi", "riesci", "sapere", "raccontami", "parlami", "ricordi",
  "fin", "ora", "adesso", "qualcosa", "tutto", "quando", "quanto", "quanti",
  "quante", "quale", "quali", "avuto", "avere", "essere", "stato", "stata",
  "era", "ero", "mi", "ti", "ci", "si", "me", "te", "nato", "nata", "andata",
  "andato", "successo", "fatto", "abbiamo", "sapevi", "detto", "com", "cos",
  "dov", "dell", "nell", "sull", "all", "dall", "quell",
]);

function hashedId(prefix: string, value: string): string {
  const digest = createHash("sha256").update(value).digest("hex").slice(0, 24);
  return `${prefix}-${digest}`;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
