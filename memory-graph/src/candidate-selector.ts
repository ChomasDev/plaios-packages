import type { MemoryQuery } from "@plaios/core/domain";
import {
  belongsTo,
  cosine,
  lexicalScore,
  matchTerms,
  searchTerms,
  searchableText,
  termWeights,
} from "./graph-values.js";
import type { RankedNode, StoredNode } from "./internal-types.js";
import type { ResolvedGraphOptions } from "./options.js";
import { GraphStore } from "./graph-store.js";
import { isChunkedParent } from "./memory-chunker.js";

interface VectorCandidates {
  nodes: readonly StoredNode[];
  scores: Map<string, number>;
}

interface HybridCandidate {
  node: StoredNode;
  vectorScore: number;
  lexical: number;
  exact: number;
  importance: number;
}

export class CandidateSelector {
  constructor(
    private readonly store: GraphStore,
    private readonly options: ResolvedGraphOptions,
    private readonly weight: (node: StoredNode, at: Date) => number,
  ) {}

  async withoutText(
    query: MemoryQuery,
    limit: number,
  ): Promise<RankedNode[]> {
    const candidateLimit = Math.min(this.options.fallbackScanLimit, limit * 4);
    const now = this.options.clock();
    const nodes = await this.store.candidateNodes(query, candidateLimit);
    return nodes
      .filter((node) => this.matches(node, query, now))
      .map((node) => ({
        node,
        score: weightScore(this.weight(node, now)),
        depth: 0,
      }))
      .sort((left, right) => query.order === "newest"
        ? right.node.createdAt.getTime() - left.node.createdAt.getTime()
        : left.node.createdAt.getTime() - right.node.createdAt.getTime())
      .slice(0, limit);
  }

  async seeds(
    text: string,
    vector: readonly number[],
    query: MemoryQuery,
    limit: number,
  ): Promise<RankedNode[]> {
    const candidates = await this.vectorCandidates(vector, query, limit);
    const now = this.options.clock();
    const terms = searchTerms(text);
    const matching = candidates.nodes.filter((node) => this.matches(node, query, now));
    const matches = matching.map((node) => matchTerms(
      terms,
      searchableText(node.type, node.entry ? "" : node.label, node.data),
      JSON.stringify(node.metadata),
    ));
    const weights = termWeights(matches);
    const scored = matching.map((node, index) => ({
      node,
      exact: matches[index]!.exact,
      lexical: lexicalScore(matches[index]!, weights),
      vectorScore: candidates.scores.get(node.id) ?? cosine(vector, node.embedding),
      importance: weightScore(this.weight(node, now)),
    }));

    return fuseHybridChannels(scored, this.options.minimumVectorSimilarity, this.options.vectorChannelWeight)
      .slice(0, Math.max(this.options.seedLimit, limit))
      .map(({ node, score }) => ({ node, score, depth: 0 }));
  }

  matches(node: StoredNode, query: MemoryQuery, now: Date): boolean {
    if (query.userId !== undefined && !belongsTo(node, query.userId)) return false;

    // A text search ranks the scene-sized chunks of a long memory, not its whole text.
    if (query.text?.trim() && isChunkedParent(node)) return false;

    if (query.sessionId !== undefined && node.sessionId !== query.sessionId) {
      return false;
    }
    if (query.kinds?.length && !query.kinds.includes(node.kind ?? "semantic")) {
      return false;
    }
    if (query.minImportance !== undefined
      && this.weight(node, now) < query.minImportance) return false;
    if (!query.metadata) return true;

    const metadata = node.entry?.metadata ?? node.metadata;
    return Object.entries(query.metadata).every(
      ([key, value]) => metadata?.[key] === value,
    );
  }

  private async vectorCandidates(
    vector: readonly number[],
    query: MemoryQuery,
    limit: number,
  ): Promise<VectorCandidates> {
    const filter: Record<string, unknown> = {};
    if (query.userId !== undefined) filter.userId = query.userId;
    if (query.sessionId !== undefined) filter.sessionId = query.sessionId;
    const vectorLimit = Math.max(
      this.options.seedLimit,
      Math.min(limit * 4, this.options.maxTraversalNodes),
    );
    const matches = await this.store.vectorQuery(vector, vectorLimit, filter);
    if (!matches) {
      return {
        nodes: await this.store.candidateNodes(query, this.options.fallbackScanLimit),
        scores: new Map(),
      };
    }
    const scores = new Map(matches.slice(0, vectorLimit).map(({ id, score }) => [id, score]));
    const nodes = await Promise.all([...scores.keys()].map((id) => this.store.node(id)));

    return {
      nodes: nodes.filter((node): node is StoredNode => node !== undefined),
      scores,
    };
  }
}

/**
 * AURA-style deterministic fusion: exact, lexical, and vector searches rank
 * independently, then reciprocal-rank fusion rewards nodes found by multiple
 * channels. This prevents a noisy hash-vector match from hiding an exact name.
 * Each vote is scaled by its score relative to the channel's best, so matching
 * two of three terms outweighs matching one, and importance only breaks ties: repeated recalls
 * inflate the weight of old memories and must not outrank better matches.
 */
function fuseHybridChannels(
  candidates: readonly HybridCandidate[],
  minimumVectorSimilarity: number,
  vectorWeight: number,
): Array<{ node: StoredNode; score: number }> {
  const scores = new Map<string, number>();
  const hits = new Map<string, number>();
  const byId = new Map(candidates.map((candidate) => [candidate.node.id, candidate]));

  addChannel(candidates.filter(({ exact }) => exact > 0), ({ exact }) => exact, 1.4);
  addChannel(candidates.filter(({ lexical }) => lexical > 0), ({ lexical }) => lexical, 1);
  addChannel(
    candidates.filter(({ vectorScore }) => vectorScore > 0 && vectorScore >= minimumVectorSimilarity),
    ({ vectorScore }) => vectorScore,
    vectorWeight,
  );

  return [...scores.entries()]
    .map(([id, fused]) => {
      const candidate = byId.get(id)!;
      const hitBoost = 1 + Math.min((hits.get(id) ?? 1) - 1, 4) * 0.05;
      return {
        node: candidate.node,
        score: fused * hitBoost + candidate.importance * IMPORTANCE_TIE_BREAK,
      };
    })
    .sort((left, right) => right.score - left.score
      || right.node.weight - left.node.weight);

  function addChannel(
    channel: readonly HybridCandidate[],
    value: (candidate: HybridCandidate) => number,
    weight: number,
  ): void {
    if (!weight || !channel.length) return;

    const ranked = [...channel].sort((left, right) => value(right) - value(left));
    const best = value(ranked[0]!);

    ranked.forEach((candidate, index) => {
      const id = candidate.node.id;
      const relative = value(candidate) / best;
      scores.set(id, (scores.get(id) ?? 0) + weight * relative / (60 + index + 1));
      hits.set(id, (hits.get(id) ?? 0) + 1);
    });
  }
}

const IMPORTANCE_TIE_BREAK = 0.0001;

function weightScore(weight: number): number {
  return weight / (1 + weight);
}
