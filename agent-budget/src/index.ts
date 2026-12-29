import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  Database,
  DatabaseStructure,
  HomeContext,
  HomeContributor,
  HomeItem,
  HomeOverview,
  MainContext,
  MainContributor,
  MainSummary,
} from "@plaios/core/domain";
import {
  manifest,
  periods,
  type AgentBudgetOptions,
  type BudgetDashboard,
  type BudgetData,
  type BudgetInput,
  type BudgetSettings,
  type Period,
  type UsageReport,
} from "./contracts.js";
import { checkSettings, eventRow, ownerKey, type UsageRow } from "./metrics.js";
import { overviewOf } from "./overview.js";
import { reportFor } from "./report.js";

export type {
  AgentBudgetOptions, BudgetDashboard, BudgetData, BudgetInput, BudgetSettings, Period, UsageReport,
} from "./contracts.js";

const alertTitles: Record<string, string> = {
  "Monthly token threshold reached": "Soglia mensile di token raggiunta",
  "Monthly estimated cost threshold reached": "Soglia di spesa mensile stimata raggiunta",
};

const structure: DatabaseStructure = {
  tables: {
    usage: {
      columns: {
        id: { type: "string", required: true },
        owner: { type: "string", required: true },
        at: { type: "string", required: true },
        metrics: { type: "json", required: true },
      },
      indexes: [{ columns: ["owner", "at", "id"] }],
    },
    settings: {
      columns: {
        id: { type: "string", required: true },
        settings: { type: "json", required: true },
      },
    },
  },
};

const orderBy = [
  { field: "at", direction: "desc" },
  { field: "id", direction: "desc" },
] as const;

export class AgentBudgetCapability implements Capability<BudgetInput, UsageReport>, MainContributor, HomeContributor {
  readonly manifest = manifest;
  private readonly database: Database;
  private readonly owner?: string;
  private readonly maxEvents: number;
  private readonly subscriptions: (() => void)[] = [];
  private ready?: Promise<void>;
  private pending = Promise.resolve();

  constructor({ database, events, ownerId, maxEvents = 5000 }: AgentBudgetOptions) {
    if (!database) throw new Error("Agent Budget requires database.");

    if (!events?.subscribe) throw new Error("Agent Budget requires events.");

    this.database = database;
    this.owner = ownerKey(ownerId);
    this.maxEvents = Number(maxEvents);

    if (!Number.isInteger(this.maxEvents) || this.maxEvents < 1 || this.maxEvents > 20_000) {
      throw new Error("maxEvents must be an integer between 1 and 20000.");
    }

    try {
      for (const type of ["turn.completed", "capability.completed", "capability.failed"]) {
        this.subscriptions.push(events.subscribe(type, (event) => {
          const row = eventRow(event);

          if (!row) return;

          const write = this.pending.then(() => this.record(row));

          // The bus receives the failure. Keep the queue available for the next event.
          this.pending = write.catch(() => undefined);

          return write;
        }));
      }
    } catch (error) {
      for (const unsubscribe of this.subscriptions) unsubscribe();

      throw error;
    }
  }

  async close() {
    for (const unsubscribe of this.subscriptions.splice(0)) unsubscribe();

    await this.pending;
  }

  uiComponents() { return []; }

  docs() {
    return [
      "Use read_agent_budget for the signed-in user's consumption, latency and tool failures.",
      'For "Quanto ho speso negli ultimi 7 giorni?" use {"period":"7d"}. Dates use UTC.',
      "Costs are estimates at current rates. Null means unknown. State when totals omit unpriced turns,",
      "token counts are estimated or incomplete, or history is at its retention limit.",
      "A turn can use several models. Never add their turn counts or costs to reconstruct totals.",
      "Individual model costs may be known even when the entire turn cannot be priced.",
      "Threshold alerts cover this calendar month regardless of the period. They never block requests.",
      "The tool cannot change rates or limits. Use the private dashboard for those settings.",
    ].join(" ");
  }

  async execute(input: BudgetInput, context: CapabilityExecutionContext): Promise<CapabilityResult<UsageReport>> {
    const owner = ownerKey(context.userId);

    if (!owner || context.metadata?.guest) {
      return failure("IDENTITY_REQUIRED", "Usage is private to the signed-in user.");
    }

    if (!input || !Object.hasOwn(input, "period") || Object.keys(input).length !== 1
        || !periods.includes(input.period)) {
      return failure("VALIDATION_ERROR", "Choose today, 7d, 30d or month.");
    }

    if (context.signal?.aborted) return failure("ABORTED", "Usage request cancelled.");

    try {
      const { report } = await this.dashboard(owner, input.period);
      return { success: true, data: report };
    } catch {
      return failure("BUDGET_UNAVAILABLE", "Could not read agent usage.");
    }
  }

  async microfrontendData(): Promise<BudgetData> {
    const owner = this.owner;

    if (!owner) return { configured: false };

    return {
      configured: true,
      dashboard: await this.dashboard(owner, "month"),
      queries: { usage: (period) => this.dashboard(owner, period) },
      actions: {
        save: async (settings, period) => {
          checkSettings(settings);
          checkPeriod(period);
          const next = structuredClone(settings);
          await this.initialize();

          try {
            await this.database.set("settings", owner, { settings: next });
          } catch {
            throw new Error("Could not save budget settings.");
          }

          return this.dashboard(owner, period);
        },
      },
    };
  }

  async homeItems({ userId, signal }: HomeContext): Promise<HomeItem[]> {
    const owner = ownerKey(userId);
    if (!owner || signal?.aborted) return [];

    const { report } = await this.dashboard(owner, "month");

    return report.month.alerts.map((alert) => ({
      // Dismissing it is for this month; next month it is news again.
      id: `${report.from.slice(0, 7)} ${alert}`,
      kind: "news" as const,
      title: alertTitles[alert] ?? alert,
      detail: "Le richieste continuano a funzionare: è solo un avviso.",
    }));
  }

  async homeOverview({ userId, signal }: HomeContext): Promise<HomeOverview | undefined> {
    const owner = ownerKey(userId);
    if (!owner || signal?.aborted) return;

    const { report } = await this.dashboard(owner, "30d");

    return overviewOf(report);
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    signal?.throwIfAborted();
    const title = "Agent Budget";
    const owner = ownerKey(userId);

    if (!owner) return { title, status: "idle" };

    const { report } = await this.dashboard(owner, "month");
    const {
      alerts,
      tokens,
      estimatedCostUsd,
      estimatedTurns,
      incompleteTurns,
      unpricedTurns,
    } = report.month;
    const status = alerts.length ? "attention" : report.totals.turns || report.plugins.length ? "ok" : "idle";
    const amount = estimatedCostUsd?.toLocaleString(locale === "it" ? "it-IT" : "en-US", {
      maximumSignificantDigits: 6,
    });

    if (locale === "it") {
      const description = report.atRetentionLimit ? "Mese in corso · limite di conservazione raggiunto."
        : status === "idle" ? "Avvia una conversazione per vedere i consumi."
        : "Consumi del mese in corso (UTC).";

      return {
        title,
        icon: "wallet",
        status,
        description,
        metrics: [
          { label: "Turni", value: report.totals.turns },
          { label: incompleteTurns ? "Token noti" : "Token", value: tokens },
          { label: amount && unpricedTurns ? "Costo stimato parziale" : "Costo stimato", value: amount ? amount + " USD" : "Non disponibile" },
          { label: "Turni con token stimati", value: estimatedTurns },
          { label: "Turni senza costo noto", value: unpricedTurns },
        ],
        items: alerts.map((id) => ({ id, title: alertTitles[id] ?? id, status: "attention" })),
      };
    }

    return {
      title,
      status,
      description: report.atRetentionLimit ? "This month · retention limit reached" : "This month · UTC",
      metrics: [
        { label: "Turns", value: report.totals.turns },
        { label: incompleteTurns ? "Known tokens" : "Tokens", value: tokens },
        { label: "Turns with estimated tokens", value: estimatedTurns },
        { label: amount && unpricedTurns ? "Partial estimate (USD)" : "Estimated USD", value: amount ? "$" + amount : "Unavailable" },
        { label: "Unpriced turns", value: unpricedTurns },
      ],
      items: alerts.map((alert) => ({ id: alert, title: alert, status: "attention" })),
    };
  }

  initialize() {
    return this.ready ??= this.database.init(structure).catch(() => {
      this.ready = undefined;
      throw new Error("Could not initialize agent usage storage.");
    });
  }

  private async record(row: UsageRow) {
    await this.initialize();
    await this.database.set("usage", row.id, row);

    // Database.delete ignores pagination. Remove only the exact rows beyond this owner's cap.
    const excess = await this.database.get<UsageRow>("usage", {
      where: { owner: row.owner },
      orderBy,
      offset: this.maxEvents,
    });

    for (const { id } of excess) await this.database.delete("usage", id);
  }

  private async dashboard(owner: string, period: Period): Promise<BudgetDashboard> {
    checkPeriod(period);
    await this.initialize();
    await this.pending;

    try {
      const row = await this.database.get<{ settings: BudgetSettings }>("settings", owner);
      const settings = row?.settings ?? { rates: [], monthlyTokens: null, monthlyUsd: null };
      const rows = await this.database.get<UsageRow>("usage", {
        where: { owner },
        orderBy,
        limit: this.maxEvents,
      });

      return { settings, report: reportFor(rows, settings, period, rows.length === this.maxEvents) };
    } catch {
      throw new Error("Could not read agent usage.");
    }
  }
}

function checkPeriod(period: Period) {
  if (!periods.includes(period)) {
    throw new Error("Invalid usage period.");
  }
}

function failure(code: string, message: string): CapabilityResult<never> {
  return { success: false, error: { code, message } };
}
