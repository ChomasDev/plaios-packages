import { actions, manifest, type ProjectInput } from "./contract.js";
import { hour, words } from "./topics.js";

export class ProjectError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function numericLimit(value: unknown, min: number, max: number, name: string) {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;

  if (typeof number !== "number" || !Number.isInteger(number) || number < min || number > max) {
    throw new Error(name + " must be an integer between " + min + " and " + max);
  }

  return number;
}

export function sensitive(text: string): boolean {
  return /\b(?:api[_ -]?key|password|passphrase|access[_ -]?token|authorization|secret)\s*[:=]/iu.test(text)
    || /\bbearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----/iu.test(text)
    || /\b(?:sk-|ghp_|github_pat_)[a-zA-Z0-9_-]{16,}/iu.test(text);
}

function invalid(message: string): never {
  throw new ProjectError("VALIDATION_ERROR", message);
}

function plain(value: unknown, limit: number, name: string): string {
  const text = typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/gu, " ") : "";

  if (!text || text.length > limit || text.includes("\0") || sensitive(text)) {
    invalid("Use 1–" + limit + " characters of plain text without credentials for " + name + ".");
  }

  return text;
}

function expiry(value: unknown, now: Date) {
  if (value === null) return new Date(now.getTime() + 90 * 24 * hour);

  if (typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/u.test(value)) {
    invalid("Use an ISO timestamp with time zone for expiresAt.");
  }

  const expiresAt = new Date(value);
  const localDate = new Date(value.slice(0, 10) + "T00:00:00Z");
  if (!(expiresAt > now) || localDate.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    invalid("expiresAt must be a valid future timestamp.");
  }

  return expiresAt;
}

const fields = manifest.inputSchema.required as (keyof ProjectInput)[];

export function parse(input: ProjectInput, now: Date) {
  if (!input || !actions.includes(input.action) || Object.keys(input).length !== fields.length ||
    !fields.every((field) => Object.hasOwn(input, field))) {
    invalid("Use the documented project_brain fields. Pass null for unused values.");
  }

  const { action } = input;
  const byId = ["branch", "pause", "resume", "forget"].includes(action);
  const writing = ["fact", "decision", "remind"].includes(action);
  const needsProject = ["fact", "decision", "show"].includes(action);
  const reminder = action === "remind";

  if ((!byId && input.id !== null) || (!writing && input.text !== null) ||
    (!needsProject && !reminder && input.project !== null) ||
    (!reminder && (input.trigger !== null || input.expiresAt !== null || input.cooldownHours !== null))) {
    invalid("Use null for fields unrelated to this action.");
  }

  const project = needsProject || (reminder && input.project !== null)
    ? plain(input.project, 64, "project") : null;
  const trigger = reminder ? plain(input.trigger, 100, "trigger") : null;
  const cooldown = input.cooldownHours ?? 24;

  if ((project && !words(project).length) || (trigger && !words(trigger).length)) {
    invalid("Use at least one word or number for the project name and trigger.");
  }

  if (!Number.isInteger(cooldown) || cooldown < 1 || cooldown > 8760) {
    invalid("cooldownHours must be an integer between 1 and 8760.");
  }

  return {
    action,
    id: byId ? plain(input.id, 64, "id") : "",
    project,
    text: writing ? plain(input.text, reminder ? 220 : 600, "text") : "",
    trigger,
    expiresAt: reminder ? expiry(input.expiresAt, now) : null,
    cooldownHours: reminder ? cooldown : null,
  };
}
