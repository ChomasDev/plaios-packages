import type { ContextFragment } from "@plaios/core/domain";
import type { Entry, Turn } from "./store.js";

export const hour = 3_600_000;
const maxContinuationAge = 2 * hour;
const headSize = 3;
const minimumOverlap = 0.18;
const continuationWords = new Set((
  "e poi anche si ok quindi allora invece continua fallo usiamo procedi riprendi " +
  "yes then also and continue use that"
).split(" "));

const stopwords = new Set((
  "come dove quando quanto ancora questo quella chi cosa vorrei posso puoi fatto fare anche " +
  "progetto nuovo sulla con della del per alla gli delle nel che una sono stato abbiamo " +
  "quale the and from how what where when was with have for are about project that this"
).split(" "));

export function words(text: string): string[] {
  const plain = text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "");

  return plain.match(/[\p{L}\p{N}]+(?:\+\+|#)?/gu) ?? [];
}

export function clip(text: string, length: number): string {
  if (text.length <= length) return text;

  const prefix = text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, "");

  return prefix + "…";
}

export function status(entry: Entry, now: Date) {
  if (entry.expiresAt && entry.expiresAt <= now) return "expired";
  if (entry.paused) return "paused";

  if (entry.lastShown && entry.cooldownHours) {
    const next = entry.lastShown.getTime() + entry.cooldownHours * hour;
    if (now.getTime() < next) return "cooldown";
  }

  return "active";
}

export function branches(turns: readonly Turn[]): Turn[][] {
  const groups = new Map<string, Turn[]>();

  for (const turn of turns) {
    const group = groups.get(turn.branchId) ?? [];
    group.push(turn);
    groups.set(turn.branchId, group);
  }

  return [...groups.values()];
}

// Prefer "Atlas Web" to "Atlas" for an overlapping name, but keep separate explicit mentions.
function mentionedProjects(tokens: string[], entries: readonly Entry[], turns: readonly Turn[]) {
  const names = new Set<string>();

  for (const item of [...entries, ...turns]) {
    if (item.project) names.add(item.project);
  }

  const candidates = [...names]
    .map((name) => ({ name, parts: words(name) }))
    .sort((a, b) => b.parts.length - a.parts.length);
  const projects = new Set<string>();

  for (let index = 0; index < tokens.length; index += 1) {
    const match = candidates.find(({ parts }) =>
      parts.length && parts.every((word, i) => tokens[index + i] === word),
    );

    if (match) {
      projects.add(match.name);
      index += match.parts.length - 1;
    }
  }

  return projects;
}

function isFollowUp(tokens: string[]): boolean {
  return tokens.length <= 12 && continuationWords.has(tokens[0]);
}

function terms(tokens: string[]) {
  return new Set(tokens.filter((word) => word.length >= 3 && !stopwords.has(word)));
}

function overlap(query: Set<string>, text: string) {
  const keys = terms(words(text));
  let shared = 0;

  for (const word of query) {
    if (keys.has(word)) shared++;
  }

  return shared ? shared / Math.sqrt(query.size * keys.size) : 0;
}

export interface TopicMatch {
  projects: Set<string>;
  query: Set<string>;
  related: { branch: Turn[]; index: number; score: number }[];
}

export function matchTopics(
  text: string,
  session: string,
  entries: readonly Entry[],
  turns: readonly Turn[],
  now: Date,
  recording = false,
): TopicMatch {
  const tokens = words(text);
  const projects = mentionedProjects(tokens, entries, turns);
  const last = turns.find((turn) => turn.session === session);
  const followUp = !projects.size && last && isFollowUp(tokens) &&
    now.getTime() - last.recordedAt.getTime() <= maxContinuationAge;

  if (followUp && last.project) projects.add(last.project);

  const query = terms(tokens);
  const related: TopicMatch["related"] = [];

  // The project identifies the scope. It cannot alone justify merging two separate topics.
  for (const name of projects) {
    for (const word of words(name)) query.delete(word);
  }

  for (const branch of branches(turns)) {
    const head = branch[0];

    if (followUp && last.branchId === head.branchId) {
      related.push({ branch, index: 0, score: 2 });
      continue;
    }

    if (projects.size && (!head.project || !projects.has(head.project))) continue;

    // Join against the head to avoid topic drift. Lookup can visit any older matching exchange.
    const candidates = recording ? branch.slice(0, headSize) : branch;
    let score = 0;
    let index = 0;

    for (const [position, turn] of candidates.entries()) {
      const similarity = overlap(query, turn.question + " " + turn.answer);
      if (similarity <= score) continue;

      score = similarity;
      index = position;
    }

    const overview = !recording && !query.size && projects.size > 0;

    if (score >= minimumOverlap || (score > 0 && projects.size > 0) || overview) {
      related.push({ branch, index, score });
    }
  }

  related.sort((a, b) => b.score - a.score);

  return { projects, query, related };
}

export function selectContext(
  text: string,
  match: TopicMatch,
  entries: readonly Entry[],
  now: Date,
  budget: number,
) {
  const fragments: ContextFragment[] = [];
  const shown: Entry[] = [];
  const tokens = new Set(words(text));

  function include(label: string, content: string, allowClip = false): boolean {
    const available = budget - label.length - 2;
    if (available < content.length && (!allowClip || available < 80)) return false;

    const value = clip(content, available);
    fragments.push({ label, text: value });
    budget -= label.length + value.length + 2;

    return true;
  }

  for (const entry of entries) {
    if (entry.kind !== "reminder" || status(entry, now) !== "active") continue;

    if (entry.project && !match.projects.has(entry.project)) continue;

    if (!entry.trigger || !words(entry.trigger).every((word) => tokens.has(word))) continue;

    if (include("Contextual reminder", entry.text)) shown.push(entry);

    if (shown.length === 3) break;
  }

  const notes = entries
    .filter((entry) => entry.kind !== "reminder" && entry.project && match.projects.has(entry.project))
    .map((note) => ({ note, score: overlap(match.query, note.text) }))
    .sort((a, b) => b.score - a.score);

  for (const { note } of notes) {
    include(note.project + " · " + note.kind, note.text, true);
  }

  for (const { branch, index } of match.related.slice(0, 2)) {
    // A follow-up often contains the answer but no topic words. Keep the adjacent exchange.
    const selected = [branch[index], branch[index - 1], branch[index + 1]].filter(Boolean);
    const excerpts = selected.map((turn) => "User — " + turn.question + "\nAssistant — " + turn.answer);

    for (const excerpt of excerpts) {
      if (!include("Earlier conversation", excerpt, true)) break;
    }
  }

  return { fragments, shown };
}
