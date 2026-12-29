import { createHash } from "node:crypto";
import type { DatabaseRecord, DomainEvent, TurnModelUsage, TurnUsage } from "@plaios/core/domain";
import { isPriceableModel, type BudgetSettings, type ModelRate } from "./contracts.js";

export interface Turn extends TurnUsage {
  type: "turn.completed";
  ok: boolean;
  channel: string;
  durationMs: number;
  firstTokenMs?: number;
  contextMs?: number;
  routeMs?: number;
  modelCalls: number;
  toolCalls: number;
  estimatedTokens: boolean;
}

interface Call {
  type: "capability.completed" | "capability.failed";
  capabilityId: string;
  ok: boolean;
  durationMs: number;
}

export interface UsageRow extends DatabaseRecord {
  id: string;
  owner: string;
  at: string;
  metrics: Turn | Call;
}

export function ownerKey(userId?: string): string | undefined {
  if (typeof userId !== "string" || !userId || userId.length > 256
      || userId.trim() !== userId || /[\p{Cc}\p{Cf}]/u.test(userId)) return;

  return createHash("sha256").update(userId).digest("hex");
}

export function eventRow(event: DomainEvent): UsageRow | undefined {
  const owner = ownerKey(event.userId);

  if (!owner || typeof event.id !== "string" || !event.id || typeof event.at !== "string") return;

  const time = Date.parse(event.at);

  if (!Number.isFinite(time) || time > Date.now()) return;

  const metrics = readMetrics(event);

  if (!metrics) return;

  return {
    id: createHash("sha256").update(owner).update(event.id).digest("hex"),
    owner,
    at: new Date(time).toISOString(),
    metrics,
  };
}

// Never spread an event here. Payloads can also carry tool output, prompts or errors.
function readMetrics({ type, data }: DomainEvent): Turn | Call | undefined {
  if (!data || typeof data.ok !== "boolean" || !duration(data.durationMs)) return;

  const { ok, durationMs, capabilityId } = data;

  if (type === "capability.completed" || type === "capability.failed") {
    if (!identifier(capabilityId)) return;

    return { type, capabilityId, durationMs, ok: ok && type !== "capability.failed" };
  }

  if (type !== "turn.completed") return;

  const { channel, firstTokenMs, contextMs, routeMs, model, modelTier } = data;
  const { modelCalls, toolCalls, inputTokens, outputTokens, estimatedTokens } = data;

  if (!identifier(channel) || !count(modelCalls) || !count(toolCalls)) return;

  // A turn can finish before routing or before any model responds.
  if (model !== undefined && !identifier(model)) return;

  if (modelTier !== undefined && !identifier(modelTier)) return;

  if (contextMs !== undefined && !duration(contextMs)) return;

  if (routeMs !== undefined && !duration(routeMs)) return;

  if (firstTokenMs !== undefined && !duration(firstTokenMs)) return;

  if (inputTokens !== undefined && !count(inputTokens)) return;

  if (outputTokens !== undefined && !count(outputTokens)) return;

  if (typeof estimatedTokens !== "boolean") return;

  const turn: Turn = {
    type,
    ok,
    channel,
    durationMs,
    firstTokenMs,
    contextMs,
    routeMs,
    model,
    modelTier,
    modelCalls,
    toolCalls,
    inputTokens,
    outputTokens,
    estimatedTokens,
  };

  if (data.modelUsage !== undefined) {
    const rows = readModels(data.modelUsage, turn);
    turn.modelUsage = rows;
    turn.model = rows.length > 1 ? "multiple" : rows[0]?.model ?? "unknown";
    turn.estimatedTokens ||= rows.some((row) => row.estimated);
  }

  return turn;
}

// An invalid breakdown stays empty. Dropping it would enable legacy pricing at the last model's rate.
function readModels(value: unknown, turn: Turn): TurnModelUsage[] {
  if (!Array.isArray(value) || !value.length || value.length > 64) return [];

  const models = new Map<string, TurnModelUsage>();
  const unpriced = new Set<string>();
  const sums: Pick<Turn, "inputTokens" | "outputTokens"> = {};
  let totalCalls = 0;

  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];

    const entry = item as Record<string, unknown>;
    const { model, calls, estimated, incomplete } = entry;
    if (!identifier(model) || !count(calls) || typeof estimated !== "boolean" || typeof incomplete !== "boolean") {
      return [];
    }

    const row = models.get(model) ?? { model, calls: 0, estimated: false, incomplete: false };
    row.calls += calls;
    totalCalls += calls;
    row.incomplete ||= incomplete;

    // A price that does not cover every report of a model would look like its whole cost.
    if (!cost(entry.costUsd)) {
      unpriced.add(model);
      delete row.costUsd;
    } else if (!unpriced.has(model)) {
      row.costUsd = (row.costUsd ?? 0) + entry.costUsd;
    }

    for (const key of ["inputTokens", "outputTokens"] as const) {
      const tokens = entry[key];
      if (tokens === undefined) {
        row.incomplete = true;
        continue;
      }

      if (!count(tokens)) return [];

      sums[key] = (sums[key] ?? 0) + tokens;
      row[key] = (row[key] ?? 0) + tokens;
    }

    row.estimated ||= estimated || row.incomplete;
    models.set(model, row);
  }

  if (totalCalls !== turn.modelCalls || sums.inputTokens !== turn.inputTokens || sums.outputTokens !== turn.outputTokens) {
    return [];
  }

  return [...models.values()];
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[\w@][\w.:/@+-]{0,159}$/.test(value)
    && !/(?:^|[/:])(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza)|:\/\//i.test(value);
}

function duration(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

function count(value: unknown): value is number {
  return duration(value) && Number.isSafeInteger(value) && value <= 1_000_000_000;
}

function cost(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1_000_000;
}

function price(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1_000_000
    && Math.round(value * 1_000_000) / 1_000_000 === value;
}

function validRate(rate: ModelRate) {
  return rate && Object.keys(rate).length === 3 && identifier(rate.model) && isPriceableModel(rate.model)
    && price(rate.inputPerMillion) && price(rate.outputPerMillion);
}

export function checkSettings(settings: BudgetSettings): void {
  if (!settings || Object.keys(settings).length !== 3 || !Array.isArray(settings.rates)
      || settings.rates.length > 64 || !settings.rates.every(validRate)
      || new Set(settings.rates.map((rate) => rate.model)).size !== settings.rates.length) {
    throw new Error("Use up to 64 distinct model IDs (excluding none, multiple and unknown) and rates from 0 to 1,000,000 USD with up to six decimals.");
  }

  const { monthlyTokens, monthlyUsd } = settings;

  if (monthlyTokens !== null && (!Number.isSafeInteger(monthlyTokens) || monthlyTokens <= 0)) {
    throw new Error("Use a positive whole number for the monthly token threshold, or leave it empty.");
  }

  if (monthlyUsd !== null && (!Number.isFinite(monthlyUsd) || monthlyUsd <= 0)) {
    throw new Error("Use a positive monthly USD threshold, or leave it empty.");
  }
}
