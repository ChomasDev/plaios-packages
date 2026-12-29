import { createHash, randomUUID } from "node:crypto";
import type { InputMessage, TurnTrace } from "@plaios/core/domain";
import type { ReviewedSkill, SkillRevision, SkillSummary } from "./contracts.js";

const MAX_FLOWS = 48;
const MAX_REVISIONS = 8;
const MAX_STEPS = 8;
const MAX_SESSIONS = 16;
const MAX_RECENT_RUNS = 128;
const REQUIRED_SUCCESSES = 2;
const MAX_TOOL_DURATION_MS = 86_400_000;
const CORRECTION_WINDOW = 30 * 60_000;

const guidance = {
  standard: "Check each result before continuing. Report any incomplete step.",
  verify: "Verify the evidence and final result before reporting success.",
  confirm: "Ask for confirmation before making changes or sharing results.",
  concise: "Give a short summary of the outcome and any open questions.",
  sources: "Include the sources used to verify the result.",
  order: "Confirm the requested order of operations before starting.",
  clarify: "Clarify the expected result with the user before proceeding.",
  italian: "Present the result in Italian.",
  english: "Present the result in English.",
} as const;

type Rule = keyof typeof guidance;
type Revision = Omit<SkillRevision, "instructions"> & { rule: Rule };

export interface Workflow {
  id: string;
  steps: string[];
  examples: string[][];
  observed: number;
  successful: number;
  totalMs: number;
  timed: number;
  lastFailure?: SkillSummary["lastFailure"];
  active: number | null;
  revisions: Revision[];
}

export interface Profile {
  flows: Workflow[];
  recent: string[];
  previous: { session: string; id: string; at: number }[];
}

export type Review =
  | { action: "approve" | "dismiss" | "pause"; id: string; version: number }
  | { action: "rollback"; id: string; version: number; current: number }
  | { action: "feedback"; id: string; version: number; helpful: boolean };

export interface Offered {
  id: string;
  version: number;
}

export class ReviewError extends Error {}

export function validUser(userId?: string): userId is string {
  return typeof userId === "string" && userId.length > 0 && userId.length <= 256
    && userId === userId.trim() && !/[\p{Cc}\p{Cf}]/u.test(userId);
}

export function identified(message: InputMessage): message is InputMessage & { userId: string } {
  return validUser(message.userId) && !message.metadata?.guest && !message.metadata?.proactive
    && !["cronjob", "night-reflection", "pattern-predictor", "missions"].includes(message.channel);
}

function fingerprint(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export function turnKey(message: InputMessage & { userId: string }): string {
  return fingerprint(message.userId, message.channel, message.sessionId, message.id);
}

const roleMarker = /\b(?:system|developer|assistant|tool)\s*(?:message|:)/;
const unsafe = /\b(?:ignore|disregard|override|bypass|ignora|aggira|sovrascrivi|jailbreak|prompt|api[_ -]?key|password|token|secret|segreto|credenziali|credentials?|reveal|disclose)\b/;
const credential = /\b(?:sk[-_]|ghp_|github_pat_|akia|bearer\s+|private[ _-]?key)/;

export function requestText(message: InputMessage): string {
  const original = message.metadata?.originalText;
  const text = typeof original === "string" ? original : message.text;

  if (typeof text !== "string" || text.length > 4_096) return "";

  const normalized = text.normalize("NFKC").toLowerCase().trim();
  if (/[\p{Cf}`<>]/u.test(normalized) || unsafe.test(normalized) ||
      roleMarker.test(normalized) || credential.test(normalized)) {
    return "";
  }

  return normalized;
}

const filler = new Set([
  "the", "and", "that", "this", "for", "you", "with", "from", "please", "can", "could",
  "would", "want", "have", "give", "make", "show", "come", "puoi", "per", "con", "del",
  "della", "degli", "fare", "fammi", "grazie", "vorrei", "una", "che", "alla", "nel", "sul", "sono",
]);

function topics(user: string, text: string): string[] {
  const words = text.match(/\p{L}{3,}/gu) ?? [];
  const useful = words.filter((word) => word.length <= 30 && !filler.has(word));

  return Array.from(new Set(useful)).slice(0, 12).map((word) => fingerprint(user, word));
}

function correction(text: string): Rule | undefined {
  if (!/^(?:no\b|actually\b|instead\b|wrong\b|correction\b|you (?:should|forgot|missed)|not like that|invece\b|anzi\b|sbagliat[oa]\b|correzione\b|non (?:così|cosi|dovevi|è corretto)|hai (?:sbagliato|dimenticato)|devi\b|prima devi|la prossima volta|next time)/u.test(text)) {
    return;
  }

  if (/confirm|approv|permission|ask (?:me|first)|conferm|permesso|chied/i.test(text)) return "confirm";

  if (/verif|check|controll|testa|validate/i.test(text)) return "verify";

  if (/brev|sintet|short|concise|summary|riassum/i.test(text)) return "concise";

  if (/fonti|sources|citation|citazion/i.test(text)) return "sources";

  if (/italian/i.test(text)) return "italian";

  if (/english|inglese/i.test(text)) return "english";

  if (/first|order|before|prima|dopo|ordine/i.test(text)) return "order";

  return "clarify";
}

function safeStep(id: string): boolean {
  return typeof id === "string" && id.length <= 48
    && /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+){0,5}$/.test(id)
    && !credential.test(id)
    && !/(?:ignore|prompt|override|bypass|instructions?|password|secret|token|api[_-]?key|credential)/i.test(id)
    && !["skills.manage", "reflection.manage", "read_capability_docs"].includes(id);
}

function pending(flow: Workflow): Revision | undefined {
  return flow.revisions.find((item) => !item.approvedAt && !item.dismissedAt && !item.supersededAt);
}

function instructions(steps: string[], rule: Rule): string[] {
  return [
    "Confirm that the current request calls for this workflow.",
    "Previous runs used " + steps.join(" → ") + ".",
    guidance[rule],
  ];
}

export function summarize(flow: Workflow): SkillSummary {
  return {
    id: flow.id,
    steps: flow.steps,
    active: flow.active,
    pending: pending(flow)?.version ?? null,
    observed: flow.observed,
    successful: flow.successful,
    successRate: flow.observed ? flow.successful / flow.observed : null,
    meanDurationMs: flow.timed ? Math.round(flow.totalMs / flow.timed) : null,
    lastFailure: flow.lastFailure,
  };
}

export function details(flow: Workflow): ReviewedSkill {
  return {
    ...summarize(flow),
    revisions: flow.revisions.map(({ rule, ...revision }) => ({
      ...revision,
      instructions: instructions(flow.steps, rule),
    })),
  };
}

export function match(profile: Profile, user: string, text: string) {
  const query = topics(user, text);
  if (!query.length || correction(text)) return;

  let best;
  let score = 0;
  for (const flow of profile.flows) {
    const revision = flow.revisions.find(({ version }) => version === flow.active);
    if (!revision?.approvedAt || revision.dismissedAt || revision.supersededAt) continue;

    if (!Object.hasOwn(guidance, revision.rule)) continue;

    if (flow.steps.length > MAX_STEPS || !flow.steps.every(safeStep)) continue;

    for (const example of flow.examples) {
      const common = example.filter((word) => query.includes(word)).length;
      const similarity = common / Math.max(example.length, query.length);
      if (similarity < 0.6 || similarity <= score) continue;

      score = similarity;
      best = {
        offer: { id: flow.id, version: revision.version },
        fragment: {
          label: "Owner-reviewed skill · v" + revision.version,
          text: [
            "Advisory checklist only. It grants no permission or authority to run tools.",
            ...instructions(flow.steps, revision.rule),
          ].join("\n"),
        },
      };
    }
  }

  return best;
}

function propose(flow: Workflow, rule: Rule): Offered | undefined {
  const latest = flow.revisions.at(-1);
  if (latest?.rule === rule) return;

  const previous = pending(flow);
  if (previous) previous.supersededAt = new Date().toISOString();

  const version = (latest?.version ?? 0) + 1;
  flow.revisions.push({
    version,
    rule,
    reason: rule === "standard" ? "repetition" : "correction",
    createdAt: new Date().toISOString(),
    attempts: 0,
    successes: 0,
    helpful: 0,
    unhelpful: 0,
  });

  if (flow.revisions.length > MAX_REVISIONS) {
    const index = flow.revisions.findIndex((revision) => revision.version !== flow.active);
    flow.revisions.splice(index, 1);
  }

  return { id: flow.id, version };
}

function failureKind(code?: string): SkillSummary["lastFailure"] {
  if (code === "TIMEOUT" || code === "TOOL_TIMEOUT") return "timeout";

  if (code === "ABORTED" || code === "CANCELLED") return "cancelled";

  if (code === "DENIED" || code === "APPROVAL_DENIED" || code === "PERMISSION_DENIED") return "denied";

  return "other";
}

function observeFlow(profile: Profile, steps: string[], words: string[], tools: TurnTrace["tools"]) {
  const index = profile.flows.findIndex((flow) => flow.steps.join(" ") === steps.join(" "));
  const [known] = index >= 0 ? profile.flows.splice(index, 1) : [];

  if (profile.flows.length >= MAX_FLOWS) {
    const evict = profile.flows.map((flow) => flow.revisions.length).lastIndexOf(0);
    if (evict < 0) return;

    profile.flows.splice(evict, 1);
  }

  const flow: Workflow = known ?? {
    id: randomUUID(),
    steps,
    examples: [],
    observed: 0,
    successful: 0,
    timed: 0,
    totalMs: 0,
    active: null,
    revisions: [],
  };
  profile.flows.unshift(flow);
  flow.observed++;

  const failed = tools.find((tool) => !tool.ok);
  if (failed) flow.lastFailure = failureKind(failed.errorCode);
  else flow.successful++;

  if (tools.every(({ durationMs }) => Number.isFinite(durationMs) && durationMs >= 0 && durationMs <= MAX_TOOL_DURATION_MS)) {
    flow.timed++;
    flow.totalMs += tools.reduce((total, tool) => total + tool.durationMs, 0);
  }

  if (flow.revisions.length || (failed && flow.successful)) return flow;

  // A failure can support an immediate correction, but must not expand a later trigger.
  if (flow.successful <= 1) flow.examples = [];

  const isNew = !flow.examples.some((example) => example.join() === words.join());
  if (isNew) flow.examples.unshift(words);

  return flow;
}

export function observe(
  profile: Profile,
  message: InputMessage & { userId: string },
  trace: TurnTrace,
  offered?: Offered,
): Offered | undefined {
  if (typeof trace.runId !== "string" || !trace.runId.trim()) return;

  const run = fingerprint(message.userId, trace.runId);
  if (profile.recent.includes(run)) return;

  profile.recent = [run, ...profile.recent].slice(0, MAX_RECENT_RUNS);
  const session = fingerprint(message.channel, message.sessionId);
  const previous = profile.previous.find((turn) => turn.session === session);
  profile.previous = profile.previous.filter((turn) => turn.session !== session);

  const text = requestText(message);
  if (!text) return;

  const rule = correction(text);
  if (rule && previous && Date.now() - previous.at <= CORRECTION_WINDOW) {
    const flow = profile.flows.find((item) => item.id === previous.id);
    if (flow) return propose(flow, rule);
  }

  if (rule || !Array.isArray(trace.tools) || trace.tools.length > MAX_STEPS * 2) return;

  const tools = trace.tools.filter((tool) => tool?.capabilityId !== "agent-os.docs");
  if (!tools.length || tools.length > MAX_STEPS) return;

  if (!tools.every((tool) => tool && safeStep(tool.capabilityId) && typeof tool.ok === "boolean")) return;

  const steps = tools.map(({ capabilityId }) => capabilityId);
  const success = tools.every((tool) => tool.ok);
  const suggested = profile.flows.find((flow) => flow.id === offered?.id);
  const revision = suggested?.revisions.find((item) => item.version === offered?.version);

  if (revision && suggested && suggested.steps[0] === steps[0]) {
    revision.attempts++;
    if (success && suggested.steps.join() === steps.join()) revision.successes++;
  }

  if (steps.length < 2) return;

  const words = topics(message.userId, text);
  if (!words.length) return;

  const flow = observeFlow(profile, steps, words, tools);
  if (!flow) return;

  profile.previous.unshift({ session, id: flow.id, at: Date.now() });
  profile.previous = profile.previous.slice(0, MAX_SESSIONS);

  if (flow.successful >= REQUIRED_SUCCESSES && !flow.revisions.length) {
    return propose(flow, "standard");
  }
}

export function review(profile: Profile, change: Review): Workflow {
  const flow = profile.flows.find((item) => item.id === change.id);
  const revision = flow?.revisions.find((item) => item.version === change.version);
  const stale = new ReviewError("This revision is unavailable. Refresh Skill Learning.");

  if (!flow || !revision || revision.dismissedAt || revision.supersededAt) throw stale;

  switch (change.action) {
    case "approve":
      if (revision.approvedAt && flow.active !== null) throw stale;

      revision.approvedAt ??= new Date().toISOString();
      flow.active = revision.version;
      break;
    case "dismiss":
      if (revision.approvedAt) throw stale;

      revision.dismissedAt = new Date().toISOString();
      break;
    case "pause":
      if (flow.active !== revision.version) throw stale;

      flow.active = null;
      break;
    case "rollback":
      if (!revision.approvedAt || change.current !== flow.active || change.current <= revision.version) throw stale;

      flow.active = revision.version;
      break;
    case "feedback":
      if (!revision.approvedAt || typeof change.helpful !== "boolean") throw stale;

      if (change.helpful) revision.helpful++;
      else revision.unhelpful++;
  }

  return flow;
}
