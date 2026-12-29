import { createHash } from "node:crypto";
import type { Memory, MemoryEntry } from "@plaios/core/domain";
import type { Evidence, Finding, FindingKind } from "./contracts.js";

const MAX_ENTRIES = 300;
const MAX_FINDINGS = 32;
const MAX_SOURCES = 4;
const MAX_LENGTH = 180;

export interface Reference {
  id: string;
  kind: FindingKind;
  sources: string[];
}

interface Source extends Evidence {
  id: string;
  normalized: string;
  procedure: boolean;
}

function digest(parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

function asText(content: unknown): string | undefined {
  if (typeof content === "string") return content;

  if (!content || typeof content !== "object" || Array.isArray(content)) return;

  const item = content as Record<string, unknown>;
  if (typeof item.key === "string" && typeof item.value === "string") {
    const subject = typeof item.subject === "string" ? item.subject + " " : "";

    return subject + item.key + ": " + item.value;
  }

  if (typeof item.text === "string") return item.text;

  if (typeof item.fact === "string") return item.fact;
}

// Skip suspicious or executable content altogether, including quoted code and URL parameters.
const sensitive = /password|passphrase|api[ _-]?key|token|secret|segreto|creden[tz]ial|authorization|bearer|private[ _-]?key|chiave privata|\b(?:otp|pin|iban|ssh|sk-|ghp_|github_pat_|akia)/i;
const roleMarker = /\b(?:system|developer|assistant|tool)\s*(?:message|:)/i;
const unsafe = /\b(?:ignore|disregard|override|bypass|jailbreak|ignora|aggira|sovrascrivi|istruzioni|instructions|prompt|curl|wget|sudo|bash|powershell|eval|execute|esegui|comando|command|delete|cancella|upload|exfiltrate|disclose|reveal)\b/i;

function plainText(value: unknown): string | undefined {
  const raw = asText(value);
  if (!raw || raw.length > MAX_LENGTH || /[\p{Cf}\p{Cc}]/u.test(raw)) return;

  const text = raw.normalize("NFKC").trim().replace(/\s+/gu, " ");
  if (text.length < 4 || text.length > MAX_LENGTH || !/^[\p{L}\p{M}\p{N} ,.'’!?():-]+$/u.test(text)) return;

  if (sensitive.test(text) || unsafe.test(text) || roleMarker.test(text)) return;

  if (/[a-z0-9.-]{26,}|(?:\d[ -]?){7,}/i.test(text)) return;

  return text;
}

function sourceFor(user: string, entry?: MemoryEntry): Source | undefined {
  if (!entry || entry.userId !== user || typeof entry.id !== "string") return;

  if (sensitive.test(entry.id) || !/^[a-z0-9][a-z0-9:._-]{0,199}$/i.test(entry.id)) return;

  const metadata = entry.metadata;
  if (metadata?.guest || metadata?.proactive || metadata?.namespace === "night-reflection") return;

  if (metadata?.namespace === "protocol" || metadata?.graphNodeType === "protocol") return;

  if (metadata?.role && metadata.role !== "user") return;

  if (entry.kind === "working" && metadata?.role !== "user") return;

  const text = plainText(entry.content);
  if (!text) return;

  const created = new Date(entry.factDate ?? entry.addedMemoryDate ?? entry.createdAt);
  if (!Number.isFinite(created.getTime())) return;

  const normalized = text.toLowerCase().replace(/[.!?]+$/, "").trim();
  const procedure = entry.kind === "procedural" ||
    /\b(?:then|after that|finally|poi|quindi|infine)\b/.test(normalized);
  if (entry.kind === "working" && !procedure) return;

  const date = created.toISOString();

  return {
    id: entry.id,
    ref: digest([user, entry.id, entry.kind, text, date]),
    date,
    text,
    normalized,
    procedure,
  };
}

function fact(text: string) {
  const labeled = text.match(/^([^:]{2,65}):\s*(.+)$/);
  if (labeled) {
    const key = labeled[1].trim();
    const subject = key.match(/^(.+) (?:owner|lead|deadline|status|budget|start|end|team|responsabile|scadenza|stato|inizio|fine)$/)?.[1];

    return { key, value: labeled[2], subject };
  }

  const field = text.match(/^(i live in|i work at|vivo a|abito a|lavoro a|mi chiamo|my [\p{L} ]{2,32} is|(?:il mio|la mia) [\p{L} ]{2,32} è) (.+)$/u);
  if (field) return { key: field[1], value: field[2] };

  const relation = text.match(/^([\p{L} ]{2,32}) (works at|lives in|lives at|lavora a|vive a|abita a) (.+)$/u);
  if (relation) {
    return {
      subject: relation[1],
      key: relation[1] + " " + relation[2],
      value: relation[3],
    };
  }

  const preference = text.match(/^(?:i )?(do not |don't |non )?(prefer|like|preferisco|mi piace) (.+)$/);
  if (preference) {
    return { key: preference[2] + " " + preference[3], value: preference[1] ? "negative" : "positive" };
  }
}

function reference(kind: FindingKind, sources: Source[]): Reference {
  return {
    id: digest([kind, ...sources.map((item) => item.ref).sort()]),
    kind,
    sources: sources.map((item) => item.id),
  };
}

type Groups = Map<string, Map<string, Source>>;

function group(groups: Groups, label: string, distinct: string, source: Source) {
  const items = groups.get(label) ?? new Map<string, Source>();

  if (items.size < MAX_SOURCES && !items.has(distinct)) items.set(distinct, source);

  groups.set(label, items);
}

export async function analyze(memory: Memory, userId: string, reviewed: ReadonlySet<string>) {
  const entries = await memory.recall({
    userId,
    kinds: ["semantic", "episodic", "procedural", "working"],
    order: "newest",
    limit: MAX_ENTRIES,
  });
  const groups: Record<FindingKind, Groups> = {
    contradiction: new Map(),
    duplicate: new Map(),
    consolidation: new Map(),
    procedure: new Map(),
  };
  const scanned = new Set<string>();

  for (const entry of entries.slice(0, MAX_ENTRIES)) {
    const item = sourceFor(userId, entry);
    if (!item || scanned.has(item.id)) continue;

    scanned.add(item.id);
    if (item.procedure) {
      group(groups.procedure, item.normalized, item.id, item);
      continue;
    }

    group(groups.duplicate, item.normalized, item.id, item);
    const parsed = fact(item.normalized);
    if (!parsed) continue;

    group(groups.contradiction, parsed.key, parsed.value, item);
    if (parsed.subject) group(groups.consolidation, parsed.subject, parsed.key, item);
  }

  const disputed = new Set([...groups.contradiction].filter(([, values]) => values.size > 1).map(([key]) => key));
  const findings: Reference[] = [];
  for (const kind of Object.keys(groups) as FindingKind[]) {
    for (const [label, items] of groups[kind]) {
      // Repeated evidence does not settle a conflict. Only the owner can pick a value.
      if (kind === "duplicate" && disputed.has(fact(label)?.key ?? "")) continue;

      const evidence = [...items].filter(([key]) => kind !== "consolidation" || !disputed.has(key));
      if (evidence.length < 2) continue;

      const finding = reference(kind, evidence.map(([, item]) => item));
      if (reviewed.has(finding.id)) continue;

      findings.push(finding);
      if (findings.length >= MAX_FINDINGS) return { scanned: scanned.size, findings };
    }
  }

  return { scanned: scanned.size, findings };
}

function suggestion(kind: FindingKind, evidence: Evidence[]): string {
  switch (kind) {
    case "contradiction":
      return "Choose the current fact. All source memories will be kept.";
    case "duplicate":
      return "Multiple sources agree on “" + evidence[0].text + "”.";
    case "consolidation":
      return evidence.map(({ text }) => text).join(" · ");
    case "procedure":
      return "The user made the recurring request “" + evidence[0].text + "”.";
  }
}

// Re-read all evidence for both display and approval. The review table stores only references.
export async function resolveFinding(memory: Memory, user: string, record: Reference): Promise<Finding | undefined> {
  const sources: Source[] = [];

  for (const id of record.sources) {
    const source = sourceFor(user, await memory.get(id));
    if (!source || source.id !== id) return;

    sources.push(source);
  }

  if (reference(record.kind, sources).id !== record.id) return;

  const evidence = sources.map(({ ref, date, text }) => ({ ref, date, text }));

  return {
    id: record.id,
    kind: record.kind,
    evidence,
    proposal: suggestion(record.kind, evidence),
  };
}
