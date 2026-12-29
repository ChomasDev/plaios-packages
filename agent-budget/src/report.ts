import type { TurnModelUsage } from "@plaios/core/domain";
import { isPriceableModel, type BudgetSettings, type Period, type PluginUsage, type Usage, type UsageReport } from "./contracts.js";
import type { Turn, UsageRow } from "./metrics.js";

const TRILLIONTHS_PER_NANO = 1_000n;

// A rate in millionths of a dollar per million tokens gives integer trillionths per token.
type Tally = Omit<Usage, "estimatedCostUsd"> & { trillionths: bigint | null };
type ModelTally = Tally & { model: string; modelTier: string | null };
type Rate = { input: bigint; output: bigint };
/** `cost` covers the models with a known price. `isPartial` says that at least one has none. */
type Price = { cost: bigint | null; isPartial: boolean; unpricedTokens: number; incomplete: boolean };
type Counters = Pick<Turn, "ok" | "modelCalls" | "toolCalls" | "inputTokens" | "outputTokens" | "estimatedTokens">;

function emptyUsage(): Tally {
  return {
    turns: 0,
    failedTurns: 0,
    modelCalls: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedTurns: 0,
    incompleteTurns: 0,
    trillionths: null,
    unpricedTurns: 0,
    unpricedTokens: 0,
  };
}

function accumulate(usage: Tally, turn: Counters, { cost, isPartial, unpricedTokens, incomplete }: Price) {
  usage.turns++;
  usage.failedTurns += Number(!turn.ok);
  usage.modelCalls += turn.modelCalls;
  usage.toolCalls += turn.toolCalls;
  usage.inputTokens += turn.inputTokens ?? 0;
  usage.outputTokens += turn.outputTokens ?? 0;
  usage.estimatedTurns += Number(turn.estimatedTokens);
  usage.incompleteTurns += Number(incomplete);

  usage.unpricedTurns += Number(isPartial);
  usage.unpricedTokens += unpricedTokens;

  if (cost !== null) usage.trillionths = (usage.trillionths ?? 0n) + cost;
}

function modelRows(turn: Turn): readonly TurnModelUsage[] {
  if (turn.modelUsage !== undefined) return turn.modelUsage;

  // Legacy hosts recorded one model and the aggregate counters only.
  const { model, modelCalls, inputTokens, outputTokens, estimatedTokens } = turn;
  if (!model || model === "none" || model === "multiple") return [];

  return [{
    model,
    calls: modelCalls,
    inputTokens,
    outputTokens,
    estimated: estimatedTokens,
    incomplete: inputTokens === undefined || outputTokens === undefined,
  }];
}

const tokensOf = ({ inputTokens = 0, outputTokens = 0 }: Partial<Pick<Turn, "inputTokens" | "outputTokens">>) => inputTokens + outputTokens;

/** The owner's rate wins over the price the provider reported. */
function modelCost(row: TurnModelUsage, rates: ReadonlyMap<string, Rate>): bigint | null {
  const { model, incomplete, inputTokens, outputTokens, costUsd } = row;
  if (incomplete || inputTokens === undefined || outputTokens === undefined) return null;

  if (!isPriceableModel(model)) return null;

  const rate = rates.get(model);
  if (!rate) return costUsd === undefined ? null : BigInt(Math.round(costUsd * 1e9)) * TRILLIONTHS_PER_NANO;

  return BigInt(inputTokens) * rate.input + BigInt(outputTokens) * rate.output;
}

function priceTurn(turn: Turn, rates: ReadonlyMap<string, Rate>, models?: Map<string, ModelTally>): Price {
  const rows = modelRows(turn);
  const mixed = rows.length > 1;
  const modelTier = mixed ? null : turn.modelTier ?? null;
  let cost: bigint | null = null;
  let isPartial = !rows.length;
  let unpricedTokens = rows.length ? 0 : tokensOf(turn);
  let incomplete = turn.inputTokens === undefined || turn.outputTokens === undefined || turn.modelUsage?.length === 0;

  for (const row of rows) {
    const amount = modelCost(row, rates);
    const missing = amount === null ? tokensOf(row) : 0;
    incomplete ||= row.incomplete;
    isPartial ||= amount === null;
    unpricedTokens += missing;
    if (amount !== null) cost = (cost ?? 0n) + amount;

    if (!models) continue;

    const current = models.get(row.model) ?? { model: row.model, modelTier, ...emptyUsage() };
    if (current.modelTier !== modelTier) current.modelTier = null;

    accumulate(current, {
      ok: turn.ok,
      modelCalls: row.calls,
      toolCalls: mixed ? 0 : turn.toolCalls,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      estimatedTokens: row.estimated,
    }, { cost: amount, isPartial: amount === null, unpricedTokens: missing, incomplete: row.incomplete });
    models.set(row.model, current);
  }

  return { cost, isPartial, unpricedTokens, incomplete };
}

function finalize<T extends Tally>({ trillionths, ...usage }: T) {
  const estimatedCostUsd = trillionths === null ? null : Number(String(trillionths) + "e-12");

  return { ...usage, estimatedCostUsd };
}

function monthlyUsage(usage: Usage, settings: BudgetSettings): UsageReport["month"] {
  const tokens = usage.inputTokens + usage.outputTokens;
  const { estimatedCostUsd, estimatedTurns, incompleteTurns, unpricedTurns } = usage;
  const { monthlyUsd, monthlyTokens } = settings;
  const alerts: string[] = [];

  if (monthlyTokens !== null && tokens >= monthlyTokens) {
    alerts.push("Monthly token threshold reached");
  }

  if (monthlyUsd !== null && estimatedCostUsd !== null && estimatedCostUsd >= monthlyUsd) {
    alerts.push("Monthly estimated cost threshold reached");
  }

  return {
    tokens,
    estimatedCostUsd,
    estimatedTurns,
    incompleteTurns,
    unpricedTurns,
    tokenLimit: monthlyTokens,
    costLimitUsd: monthlyUsd,
    alerts,
  };
}

function mean(values: number[]) {
  if (!values.length) return null;

  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

interface PluginSamples {
  failures: number;
  durations: number[];
}

function pluginUsage([capabilityId, { failures, durations }]: [string, PluginSamples]): PluginUsage {
  const calls = durations.length;
  durations.sort((a, b) => a - b);

  return {
    capabilityId,
    calls,
    failures,
    averageMs: mean(durations)!,
    p95Ms: durations[Math.ceil(calls * 0.95) - 1],
  };
}

export function reportFor(
  rows: readonly UsageRow[],
  settings: BudgetSettings,
  period: Period,
  atRetentionLimit: boolean,
): UsageReport {
  const through = new Date().toISOString();
  const monthStart = through.slice(0, 7) + "-01";
  const days = period === "7d" ? 7 : period === "30d" ? 30 : 1;
  const from = period === "month"
    ? monthStart
    : new Date(Date.parse(through) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const rates = new Map(settings.rates.map((rate) => [rate.model, {
    input: BigInt(Math.round(rate.inputPerMillion * 1_000_000)),
    output: BigInt(Math.round(rate.outputPerMillion * 1_000_000)),
  }]));
  const totals = emptyUsage();
  const month = emptyUsage();
  const history = new Map<string, Tally>();
  const models = new Map<string, ModelTally>();
  const plugins = new Map<string, PluginSamples>();
  const channels = new Map<string, number>();
  const durations: number[] = [];
  const context: number[] = [];
  const routing: number[] = [];
  const firstTokens: number[] = [];

  for (const { at, metrics } of rows) {
    if (at > through || (at < from && at < monthStart)) continue;

    if (metrics.type !== "turn.completed") {
      if (at < from) continue;

      const sample = plugins.get(metrics.capabilityId) ?? { failures: 0, durations: [] };
      sample.durations.push(metrics.durationMs);
      sample.failures += Number(!metrics.ok);
      plugins.set(metrics.capabilityId, sample);
      continue;
    }

    const { channel } = metrics;
    const price = priceTurn(metrics, rates, at >= from ? models : undefined);

    if (at >= monthStart) accumulate(month, metrics, price);

    if (at < from) continue;

    const day = at.slice(0, 10);
    const daily = history.get(day) ?? emptyUsage();
    accumulate(totals, metrics, price);
    accumulate(daily, metrics, price);
    history.set(day, daily);
    channels.set(channel, (channels.get(channel) ?? 0) + 1);

    durations.push(metrics.durationMs);

    if (metrics.contextMs !== undefined) context.push(metrics.contextMs);

    if (metrics.routeMs !== undefined) routing.push(metrics.routeMs);

    if (metrics.firstTokenMs !== undefined) firstTokens.push(metrics.firstTokenMs);
  }

  return {
    period,
    from,
    through,
    atRetentionLimit,
    totals: finalize(totals),
    month: monthlyUsage(finalize(month), settings),
    latency: {
      durationMs: mean(durations),
      firstTokenMs: mean(firstTokens),
      contextMs: mean(context),
      routeMs: mean(routing),
    },
    models: [...models.values()].map(finalize).sort((a, b) => b.turns - a.turns),
    channels: Array.from(channels, ([channel, turns]) => ({ channel, turns })),
    plugins: [...plugins].map(pluginUsage).sort((a, b) => b.failures - a.failures || b.calls - a.calls),
    history: Array.from(history, ([day, usage]) => ({ day, ...finalize(usage) })).reverse(),
  };
}
