import { randomUUID } from "node:crypto";
import type {
  Capability,
  CapabilityCatalog,
  CapabilityManifest,
} from "@plaios/core/domain";
import type {
  EventCondition,
  MissionInput,
  MissionOptions,
  MissionStep,
  Operation,
} from "./contracts.js";
import { actions, manifest } from "./manifest.js";
import type { Mission, SavedStep } from "./store.js";

const HOUR = 60 * 60 * 1_000;
const DEFAULT_CALLS = "t3code.control:read_thread,lists.manage:show,lists.manage:list";
const identifier = /^[a-zA-Z0-9._-]{1,120}$/;
const eventName = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:[.:][a-zA-Z0-9][a-zA-Z0-9_-]*)*$/;
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;
const forbiddenKeys = new Set([
  "proto", "prototype", "constructor", "userid", "ownerid", "sessionid",
  "guest", "role", "bypassmodel", "approvalid", "context", "metadata",
  "token", "accesstoken", "authorization", "password", "apikey", "secret",
  "privatekey", "command", "script", "tool", "shell", "systemprompt",
]);

function privileged(key: string): boolean {
  return forbiddenKeys.has(key.replace(/[^a-z0-9]/gi, "").toLowerCase());
}

export class MissionError extends Error {
  constructor(message: string, readonly code = "VALIDATION_ERROR") {
    super(message);
  }
}

function text(value: unknown, limit: number, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u001f]/u.test(value)) {
    throw new MissionError(`Use 1–${limit} characters on one line for ${field}.`);
  }

  return value.trim();
}

function bounded(value: unknown, max: number, field: string): number {
  const count = Number(value);

  if (!Number.isInteger(count) || count < 1 || count > max) {
    throw new MissionError(`${field} must be an integer between 1 and ${max}.`);
  }

  return count;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function fields(value: unknown, allowed: readonly string[]): void {
  if (!record(value) || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new MissionError("Unexpected fields in mission request.");
  }
}

export function validateCommand(input: MissionInput): void {
  fields(input, manifest.inputSchema.required as string[]);

  if (!actions.includes(input.action)) {
    throw new MissionError("Unknown mission action.");
  }

  if (input.action === "create" || input.action === "list") {
    if (input.id != null) {
      throw new MissionError("Use null for id on create and list.");
    }
  } else {
    text(input.id, 80, "id");
  }

  if (input.action !== "create" && [input.goal, input.steps, input.deadline, input.waitFor, input.dependsOn].some((value) => value != null)) {
    throw new MissionError("Plan fields are only valid on create.");
  }
}

function verifyKeys(value: unknown, depth = 0): void {
  if (depth > 8) {
    throw new MissionError("Step input is nested too deeply.");
  }

  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new MissionError("Step input must contain finite values.");
  }

  if (!value || typeof value !== "object") return;

  for (const [key, child] of Object.entries(value)) {
    if (privileged(key)) {
      throw new MissionError("Step input cannot include credentials, identity or privileged commands.");
    }

    verifyKeys(child, depth + 1);
  }
}

export function argumentsOf(step: MissionStep): Record<string, unknown> {
  if (typeof step.inputJson !== "string" || step.inputJson.length > 4_096) {
    throw new MissionError("Use a JSON object up to 4096 characters for inputJson.");
  }

  let input: unknown;

  try {
    input = JSON.parse(step.inputJson);
  } catch {
    throw new MissionError("Invalid inputJson. Use a JSON object.");
  }

  if (!record(input)) {
    throw new MissionError("Step input must be an object.");
  }

  verifyKeys(input);

  if ("action" in input && (typeof input.action !== "string" || !identifier.test(input.action))) {
    throw new MissionError("Invalid step action.");
  }

  return input;
}

function parseWait(wait: EventCondition | null | undefined, hasBus: boolean): EventCondition | undefined {
  if (wait == null) return;

  if (!hasBus) {
    throw new MissionError("Waiting for an event requires the event bus.", "EVENTS_UNAVAILABLE");
  }

  fields(wait, ["type", "source", "correlationId"]);

  if ([wait.type, wait.source].some((value) => typeof value !== "string" || value.length > 128 || !eventName.test(value)) ||
      text(wait.correlationId, 256, "correlationId") !== wait.correlationId) {
    throw new MissionError("Event type, source and correlation ID must be exact.");
  }

  return { ...wait };
}

export function readPath(step: MissionStep, data: unknown): unknown {
  let value = data;

  for (const key of step.path.split(".")) {
    if (!value || typeof value !== "object") return undefined;

    value = Object.getOwnPropertyDescriptor(value, key)?.value;
  }

  return value;
}

function stepFields(step: MissionStep): void {
  fields(step, ["title", "capabilityId", "inputJson", "path", "equals"]);

  if (typeof step.path !== "string" || step.path.length > 160 ||
      step.path.split(".").some((key) => !/^[\w-]+$/.test(key) || privileged(key))) {
    throw new MissionError("Use a dotted path to a field in the result.");
  }

  if (typeof step.equals === "string") {
    text(step.equals, 120, "equals");
    return;
  }

  if (typeof step.equals !== "boolean" && !Number.isFinite(step.equals)) {
    throw new MissionError("Expected value must be a string, number or boolean.");
  }
}

function operation(manifest: CapabilityManifest, action?: string): Operation | undefined {
  const { execution } = manifest;
  const retrySafe = execution?.idempotent === true ||
    Boolean(action && execution?.idempotentActions?.includes(action));

  if (!retrySafe && !execution?.requiresApproval) return;

  const properties = manifest.inputSchema.properties;
  const fields = record(properties) ? Object.keys(properties) : [];
  const selector = record(properties) ? properties.action : undefined;

  if (fields.includes("action") && !action) return;

  if (record(selector) && Array.isArray(selector.enum) && !selector.enum.includes(action)) return;

  return {
    capabilityId: manifest.id,
    action,
    retrySafe,
    fields: fields.filter((key) => key !== "action" && !privileged(key)),
  };
}

export class MissionPolicy {
  private readonly discovery: CapabilityCatalog;
  readonly calls: string[];
  readonly maxAttempts: number;
  readonly retryMs: number;
  readonly timeoutMs: number;
  readonly outputChannel: string;

  constructor(options: MissionOptions) {
    this.discovery = options.capabilityDiscovery;
    const calls = (options.allowedCalls ?? DEFAULT_CALLS).split(",").map((key) => key.trim()).filter(Boolean);
    this.calls = [...new Set(calls)];

    for (const call of this.calls) {
      const [id, action, extra] = call.split(":");

      if (!identifier.test(id) || extra !== undefined || (action !== undefined && !identifier.test(action)) ||
          /^(missions|approvals?|plaios|ssh|cli|desktop|cronjobs?|subagents?)\./i.test(id) ||
          /^(call_tool|exec|osascript|approve|grant|launch_agent|shell)$/i.test(action)) {
        throw new MissionError("Use exact, non-privileged capability IDs and action names in allowedCalls.");
      }
    }

    this.maxAttempts = bounded(options.maxAttempts ?? 6, 20, "maxAttempts");
    this.retryMs = bounded(options.retrySeconds ?? 15, 300, "retrySeconds") * 1_000;
    this.timeoutMs = bounded(options.timeoutSeconds ?? 30, 300, "timeoutSeconds") * 1_000;
    this.outputChannel = text(options.outputChannel ?? "telegram", 64, "outputChannel");
  }

  async operations(): Promise<Operation[]> {
    const operations: Operation[] = [];

    for (const call of this.calls) {
      const [id, action] = call.split(":");
      const capability = await this.discovery.get(id);
      const entry = capability?.manifest.id === id && operation(capability.manifest, action);

      if (entry) operations.push(entry);
    }

    return operations;
  }

  async resolve(step: MissionStep): Promise<{ target: Capability; operation: Operation }> {
    const input = argumentsOf(step);
    const action = input.action as string | undefined;
    const id = text(step.capabilityId, 120, "capabilityId");
    const key = action ? `${id}:${action}` : id;

    if (!identifier.test(id) || !this.calls.includes(key)) {
      throw new MissionError("Operation is outside allowedCalls.", "CAPABILITY_DENIED");
    }

    const target = await this.discovery.get(id);
    const entry = target && operation(target.manifest, action);

    if (!target || target.manifest.id !== id || !entry) {
      throw new MissionError("This operation needs an installed idempotent or approval-protected capability.", "CAPABILITY_DENIED");
    }

    const { properties, required, additionalProperties } = target.manifest.inputSchema;

    if (additionalProperties === false && record(properties) &&
        Object.keys(input).some((key) => !Object.hasOwn(properties, key))) {
      throw new MissionError("Unexpected arguments for the selected operation.");
    }

    if (Array.isArray(required) && required.some((key) => !Object.hasOwn(input, key))) {
      throw new MissionError("Missing required arguments for the selected operation.");
    }

    return { target, operation: entry };
  }

  async plan(input: MissionInput, userId: string, origin: string, hasBus: boolean): Promise<Mission> {
    const goal = text(input.goal, 180, "goal");
    const now = new Date();
    const deadline = input.deadline ?? new Date(now.getTime() + HOUR).toISOString();
    const end = Date.parse(deadline);

    if (typeof deadline !== "string" || !timestamp.test(deadline) ||
        !Number.isFinite(end) || end <= now.getTime() || end > now.getTime() + 30 * 24 * HOUR) {
      throw new MissionError("Use an ISO deadline with timezone within the next 30 days.");
    }

    const dependsOn = input.dependsOn ?? [];

    if (!Array.isArray(dependsOn) || dependsOn.length > 8) {
      throw new MissionError("Provide up to eight existing mission IDs.");
    }

    if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 8) {
      throw new MissionError("Provide one to eight ordered steps.");
    }

    const steps: SavedStep[] = [];

    for (const step of input.steps) {
      stepFields(step);
      const { target, operation } = await this.resolve(step);
      steps.push({
        ...step,
        title: text(step.title, 100, "step title"),
        capabilityId: operation.capabilityId,
        action: operation.action,
        version: target.manifest.version,
        retrySafe: operation.retrySafe,
        attempts: 0,
      });
    }

    return {
      id: randomUUID(),
      userId,
      origin,
      goal,
      steps,
      deadline: new Date(end).toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      dependsOn: [...new Set(dependsOn.map((id) => text(id, 80, "dependency")))],
      waitFor: parseWait(input.waitFor, hasBus),
      status: "queued",
      detail: "Queued for background execution.",
    };
  }
}
