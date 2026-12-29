import type { CapabilityManifest, Database, EventBus } from "@plaios/core/domain";

export interface AgentBudgetOptions {
  database: Database;
  events: EventBus;
  ownerId?: string;
  maxEvents?: number | string;
}

export const periods = ["today", "7d", "30d", "month"] as const;
export type Period = (typeof periods)[number];

export interface BudgetInput {
  period: Period;
}

export interface ModelRate {
  model: string;
  inputPerMillion: number;
  outputPerMillion: number;
}

export function isPriceableModel(model: string): boolean {
  return model !== "unknown" && model !== "none" && model !== "multiple";
}

export interface BudgetSettings {
  rates: ModelRate[];
  monthlyUsd: number | null;
  monthlyTokens: number | null;
}

export interface Usage {
  turns: number;
  failedTurns: number;
  modelCalls: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  estimatedTurns: number;
  incompleteTurns: number;
  estimatedCostUsd: number | null;
  unpricedTurns: number;
  /** Tokens left out of the cost, because their model had no known price. */
  unpricedTokens: number;
}

export interface PluginUsage {
  capabilityId: string;
  calls: number;
  failures: number;
  averageMs: number;
  p95Ms: number;
}

export interface UsageReport {
  period: Period;
  from: string;
  through: string;
  atRetentionLimit: boolean;
  totals: Usage;
  latency: {
    durationMs: number | null;
    firstTokenMs: number | null;
    contextMs: number | null;
    routeMs: number | null;
  };
  models: (Usage & { model: string; modelTier: string | null })[];
  channels: { channel: string; turns: number }[];
  plugins: PluginUsage[];
  history: (Usage & { day: string })[];
  month: {
    tokens: number;
    estimatedCostUsd: number | null;
    estimatedTurns: number;
    incompleteTurns: number;
    unpricedTurns: number;
    tokenLimit: number | null;
    costLimitUsd: number | null;
    alerts: string[];
  };
}

export interface BudgetDashboard {
  settings: BudgetSettings;
  report: UsageReport;
}

export interface BudgetData {
  configured: boolean;
  dashboard?: BudgetDashboard;
  queries?: { usage(period: Period): Promise<BudgetDashboard> };
  actions?: { save(settings: BudgetSettings, period: Period): Promise<BudgetDashboard> };
}

export const manifest: CapabilityManifest = {
  id: "agent-budget.read",
  version: "0.1.0",
  name: "read_agent_budget",
  description: "Read your token usage, estimated costs, latency and plugin failures. Consumi, costi e prestazioni dell'agente.",
  inputSchema: {
    type: "object",
    properties: {
      period: {
        type: "string",
        enum: periods,
        description: "Today, 7 or 30 days including today, or this month to date. All UTC.",
      },
    },
    required: ["period"],
    additionalProperties: false,
  },
  permissions: ["agent-budget.read"],
  tags: ["budget", "usage", "tokens", "latency", "cost", "costi", "consumi", "prestazioni"],
  execution: { idempotent: true },
  examples: [{ request: "Quanto ho speso questo mese?", arguments: { period: "month" } }],
};
