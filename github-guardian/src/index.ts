import { randomUUID } from "node:crypto";
import type {
  Capability, CapabilityExecutionContext, CapabilityResult, Database, DatabaseRecord,
  DatabaseStructure, Environment, EventBus, HomeContext, HomeContributor, HomeItem, HomeOverview, InputInterface, InputListener, MainContext, MainContributor, MainSummary,
} from "@plaios/core/domain";
import { cliToken } from "./cli-token.js";
import { compareRuns, fetchRuns, GitHubError, target } from "./github.js";
import {
  docs, manifest, maxMinutes, maxWatches, minMinutes, validFields,
  type Change, type GuardianInput, type GuardianOutput, type RepositoryWatch,
} from "./manifest.js";
import { overviewOf } from "./overview.js";
import { italianReview, reviewDraft, runUrl } from "./review.js";

export type { Change, GuardianInput, GuardianOutput, RepositoryWatch, WorkflowRun } from "./manifest.js";

export interface GitHubGuardianOptions {
  database: Database;
  ownerId?: string;
  events?: EventBus;
  outputChannel?: string;
  token?: string;
  /** Without a token, uses the login of the GitHub CLI on this machine. */
  githubCli?: boolean;
  env?: Pick<Environment, "get">;
  intervalMinutes?: number;
  fetch?: typeof fetch;
  readCliToken?: () => Promise<string>;
}

type Watch = RepositoryWatch & { etag: string | null };
type Result = CapabilityResult<GuardianOutput>;

interface State extends DatabaseRecord {
  id: string;
  watches: Watch[];
  retryAt: number;
  alertedAt: number;
}

const minute = 60_000;
const alertCooldown = 15 * minute;
const newsAge = 3 * 24 * 60 * minute;
const structure: DatabaseStructure = {
  tables: {
    guardian: {
      columns: {
        id: { type: "string", required: true },
        watches: { type: "json", required: true },
        retryAt: { type: "number", required: true },
        alertedAt: { type: "number", required: true },
      },
    },
  },
};

function failure(code: string, message: string): Result {
  return { success: false, error: { code, message } };
}

function schedule(intervalMinutes: number, notify: boolean) {
  if (!Number.isInteger(intervalMinutes) || intervalMinutes > maxMinutes ||
      (intervalMinutes !== 0 && intervalMinutes < minMinutes)) {
    throw new GitHubError("VALIDATION_ERROR", "Choose 0 for manual checks or an interval of 5–10080 minutes.");
  }

  if (typeof notify !== "boolean" || (notify && !intervalMinutes)) {
    throw new GitHubError("VALIDATION_ERROR", "Alerts require a periodic check.");
  }

  const nextCheckAt = intervalMinutes ? Date.now() + intervalMinutes * minute : null;

  return { intervalMinutes, notify, nextCheckAt };
}

function visible({ etag, ...watch }: Watch): RepositoryWatch {
  return watch;
}

function result(watch: Watch, changes?: Change[]): Result {
  const failed = watch.runs.find((run) => run.conclusion !== "success");

  return {
    success: true,
    data: {
      watch: visible(watch),
      changes,
      review: failed && reviewDraft(watch.repository, failed.id),
    },
  };
}

function runDetail(watch: RepositoryWatch, failed: number, it: boolean) {
  if (watch.lastError != null) return it ? "Ultimo controllo non riuscito." : watch.lastError;

  if (!watch.runs.length) {
    if (watch.checkedAt === null) return it ? "Primo controllo da eseguire." : "Not checked yet";

    return it ? "Nessuna esecuzione con esito definitivo." : "No decisive runs";
  }

  if (!failed) return it ? "Tutti i workflow sono riusciti." : "All passing";

  if (it) return failed === 1 ? "1 workflow non riuscito" : `${failed} workflow non riusciti`;

  return `${failed} failing ${failed === 1 ? "workflow" : "workflows"}`;
}

export class GitHubGuardian implements InputInterface, Capability<GuardianInput, GuardianOutput>, MainContributor, HomeContributor {
  readonly channel = "github-guardian";
  readonly manifest = manifest;
  private readonly database: Database;
  private readonly events?: EventBus;
  private readonly outputChannel: string;
  private readonly ownerId: string;
  readonly #token?: string;
  private readonly readCliToken?: () => Promise<string>;
  private readonly requestGitHub: typeof fetch;
  private readonly defaultMinutes: number;
  private ready?: Promise<void>;
  private pending?: Promise<Result>;
  private lifetime = new AbortController();
  private listener?: InputListener;
  private timer?: NodeJS.Timeout;

  constructor(options: GitHubGuardianOptions) {
    if (!options.database) throw new Error("GitHub Guardian requires a database.");

    const owner = options.ownerId?.trim() ?? "";
    this.ownerId = /^(?:guest|anonymous|anon)$/i.test(owner) ? "" : owner;
    this.database = options.database;
    this.events = options.events;
    this.outputChannel = options.outputChannel?.trim() ?? "telegram";

    if (!/^[\w][\w.-]{0,63}$/.test(this.outputChannel)) {
      throw new Error("Provide a valid private output channel.");
    }

    this.requestGitHub = options.fetch ?? fetch;
    this.#token = options.token?.trim();

    if (this.#token && !/^[!-~]{1,2048}$/.test(this.#token)) {
      throw new Error("Invalid GitHub token.");
    }

    if (options.githubCli === true) this.readCliToken = options.readCliToken ?? (() => cliToken(options.env));

    this.defaultMinutes = schedule(options.intervalMinutes ?? 0, false).intervalMinutes;
  }

  docs() { return docs; }
  uiComponents() { return []; }

  private async read(): Promise<State> {
    try {
      this.ready ??= this.database.init(structure);
      await this.ready;

      return await this.database.get<State>("guardian", this.ownerId)
        ?? { id: this.ownerId, watches: [], retryAt: 0, alertedAt: 0 };
    } catch {
      this.ready = undefined;
      throw new Error("Could not access the GitHub Guardian database.");
    }
  }

  private async save(state: State) {
    await this.database.set("guardian", this.ownerId, state);
    this.plan(state);
  }

  async start(listener: InputListener): Promise<void> {
    if (this.listener) throw new Error("GitHub Guardian is already listening.");

    const { signal } = this.lifetime;
    this.listener = listener;

    try {
      if (this.ownerId) this.plan(await this.read());

      if (signal.aborted) return;

      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    } catch {
      await this.stop();
      throw new Error("GitHub Guardian could not load its watches.");
    }
  }

  async stop() {
    this.listener = undefined;
    clearInterval(this.timer);
    this.lifetime.abort();
    await this.pending;
    this.lifetime = new AbortController();
  }

  close() { return this.stop(); }

  private plan({ watches, retryAt }: State) {
    clearInterval(this.timer);
    if (!this.listener) return;

    const next = watches.filter((item) => item.nextCheckAt !== null)
      .sort((a, b) => a.nextCheckAt! - b.nextCheckAt!)[0];
    if (!next) return;

    let due = Math.max(retryAt, next.nextCheckAt!);
    this.timer = setInterval(() => {
      if (this.pending || Date.now() < due) return;

      // Respect the interval even if writing the result to storage fails.
      due = Date.now() + next.intervalMinutes * minute;
      void this.request({ action: "check", id: next.id }, true);
    }, minute / 2);
    this.timer.unref?.();
  }

  async execute(input: GuardianInput, context: CapabilityExecutionContext): Promise<Result> {
    if (!this.ownerId || context.userId !== this.ownerId || context.metadata?.guest || context.metadata?.anonymous) {
      return failure("OWNER_REQUIRED", "Only the configured owner can manage GitHub Guardian.");
    }

    return this.request(input, false, context.signal);
  }

  private async request(input: GuardianInput, scheduled = false, signal?: AbortSignal): Promise<Result> {
    if (!this.ownerId) return failure("OWNER_REQUIRED", "Set AGENT_OS_USER_ID to manage GitHub Guardian.");

    if (this.pending) return failure("BUSY", "A GitHub Guardian operation is already in progress.");

    const active = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    this.pending = this.apply(input, scheduled, active).catch((error: unknown) => {
      if (error instanceof GitHubError) return failure(error.code, error.message);

      return failure("STORAGE_ERROR", "Could not access the GitHub Guardian database.");
    });

    try {
      return await this.pending;
    } finally {
      this.pending = undefined;
    }
  }

  private async apply(input: GuardianInput, scheduled: boolean, signal: AbortSignal): Promise<Result> {
    if (!validFields(input)) {
      return failure("VALIDATION_ERROR", "Use the documented GitHub Guardian fields.");
    }

    if (signal.aborted) return failure("ABORTED", "Operation cancelled.");

    const state = await this.read();
    if (signal.aborted) return failure("ABORTED", "Operation cancelled.");

    if (input.action === "list") {
      const watches = state.watches.map(({ runs, changes, etag, ...summary }) => summary);

      return { success: true, data: { watches } };
    }

    if (input.action === "add") {
      const fields = target(input);
      const timing = schedule(input.intervalMinutes ?? this.defaultMinutes, input.notify ?? false);
      if (state.watches.length >= maxWatches) {
        return failure("WATCH_LIMIT", `Keep up to ${maxWatches} repository watches.`);
      }

      if (state.watches.some((item) => item.repository === fields.repository &&
          item.workflow === fields.workflow && item.branch === fields.branch)) {
        return failure("DUPLICATE_WATCH", "This repository and filter are already being watched.");
      }

      const watch: Watch = {
        id: randomUUID(),
        ...fields,
        ...timing,
        etag: null,
        checkedAt: null,
        lastError: null,
        runs: [],
        changes: [],
      };
      state.watches.push(watch);
      await this.save(state);

      return result(watch);
    }

    const watch = state.watches.find((item) => item.id === input.id);
    if (!watch) return failure("NOT_FOUND", "Choose a saved GitHub watch.");

    switch (input.action) {
      case "show":
        return result(watch);
      case "check":
        return this.check(state, watch, scheduled, signal);
      case "schedule":
        Object.assign(watch, schedule(input.intervalMinutes ?? NaN, input.notify ?? false));
        await this.save(state);
        return result(watch);
      case "remove":
        state.watches = state.watches.filter((item) => item.id !== watch.id);
        await this.save(state);
        return { success: true, data: {} };
      default:
        return failure("VALIDATION_ERROR", "Unknown GitHub Guardian action.");
    }
  }

  private async check(state: State, watch: Watch, scheduled: boolean, signal: AbortSignal): Promise<Result> {
    if (state.retryAt > Date.now()) {
      return failure("GITHUB_RATE_LIMITED", `Retry after ${new Date(state.retryAt).toISOString()}.`);
    }

    let response;
    try {
      const token = this.#token ?? await this.readCliToken?.();
      response = await fetchRuns(watch, this.requestGitHub, token, signal);
    } catch (error) {
      if (signal.aborted) return failure("ABORTED", "Check cancelled.");

      if (!(error instanceof GitHubError)) throw error;

      state.retryAt = error.retryAt;
      watch.lastError = error.message;
      watch.checkedAt = Date.now();
      Object.assign(watch, schedule(watch.intervalMinutes, watch.notify));
      await this.save(state);

      return failure(error.code, error.message);
    }

    if (signal.aborted) return failure("ABORTED", "Check cancelled.");

    const now = Date.now();
    const { runs, changes } = compareRuns(watch.runs, response.runs, now);
    Object.assign(watch, schedule(watch.intervalMinutes, watch.notify), {
      checkedAt: now,
      lastError: null,
      etag: response.etag,
      runs,
      changes: [...changes, ...watch.changes].slice(0, 30),
    });
    state.retryAt = response.retryAt;
    const alert = scheduled && watch.notify && changes.length > 0 &&
      (!state.alertedAt || now - state.alertedAt >= alertCooldown);
    if (alert) state.alertedAt = now;

    // Commit the comparison and alert budget together before any subscriber can observe it.
    await this.save(state);

    if (changes.length && !signal.aborted) await this.announce(watch.id, changes, alert);

    return result(watch, changes);
  }

  private async announce(watchId: string, changes: Change[], alert: boolean) {
    const failures = changes.filter((change) => change.kind === "failure").length;
    const recoveries = changes.length - failures;
    const data = { watchId, failures, recoveries };

    try {
      await this.events?.publish({
        type: "github.changed",
        userId: this.ownerId,
        correlationId: watchId,
        data,
      });
    } catch {
      console.warn("[github-guardian] Could not publish the saved changes.");
    }

    if (!alert || !this.listener) return;

    const summary = [
      failures && `${failures} ${failures === 1 ? "failure" : "failures"}`,
      recoveries && `${recoveries} ${recoveries === 1 ? "recovery" : "recoveries"}`,
    ].filter(Boolean).join(" and ");

    try {
      await this.listener({
        id: randomUUID(),
        channel: this.channel,
        sessionId: `github-guardian-${watchId}`,
        userId: this.ownerId,
        createdAt: new Date(),
        text: `GitHub Guardian recorded ${summary}. ` +
          "See GitHub Guardian for run details and T3 Code review drafts for open failures.",
        metadata: {
          notificationOnly: true,
          proactive: true,
          preferredOutputChannel: this.outputChannel,
          ...data,
        },
      });
    } catch {
      console.warn("[github-guardian] Could not deliver the scheduled alert.");
    }
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const title = "GitHub Guardian";

    if (!this.ownerId || userId !== this.ownerId || signal?.aborted) return { title, status: "idle" };

    const it = locale === "it";
    const { watches, retryAt } = await this.read();
    const items = watches.map((watch) => {
      const failed = watch.runs.filter((run) => run.conclusion !== "success").length;

      return {
        id: watch.id,
        title: [watch.repository, watch.workflow, watch.branch].filter(Boolean).join(" · "),
        detail: runDetail(watch, failed, it),
        status: watch.lastError || failed ? "attention" : watch.runs.length ? "ok" : "idle",
      };
    });
    const pause = retryAt > Date.now() ? new Date(retryAt) : undefined;
    const attention = Boolean(pause) || items.some((item) => item.status === "attention");
    const scheduled = watches.filter((item) => item.intervalMinutes).length;
    let description = pause ? `GitHub paused checks until ${pause.toISOString()}.` : undefined;

    if (it && !pause) {
      description = watches.length
        ? "Controlla gli ultimi esiti di GitHub Actions."
        : "Aggiungi un repository per seguire GitHub Actions.";
    }

    if (it && pause) {
      const until = pause.toLocaleString("it-IT", {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "UTC",
      });

      description = `Controlli sospesi fino al ${until} UTC.`;
    }

    return {
      title,
      ...(it && { icon: "git-branch" }),
      description,
      status: attention ? "attention" : items.some((item) => item.status === "ok") ? "ok" : "idle",
      metrics: [
        { label: it ? "Monitoraggi" : "Watches", value: watches.length },
        { label: it ? "Programmati" : "Scheduled", value: scheduled },
      ],
      items: items.sort((a, b) => a.status.localeCompare(b.status)).slice(0, 5),
    };
  }

  async homeItems({ userId, signal }: HomeContext): Promise<HomeItem[]> {
    if (!this.ownerId || userId !== this.ownerId || signal?.aborted) return [];

    const { watches } = await this.read();

    return watches.flatMap((watch) => watch.changes
      .filter(({ at }) => Date.now() - at < newsAge)
      // Several changes of one workflow are one piece of news: the latest.
      .filter((change, index, all) => all.findIndex(({ run }) => run.workflowId === change.run.workflowId) === index)
      .map(({ at, kind, run }) => {
        const failed = kind === "failure";

        return {
          id: `${run.id}-${run.attempt}-${kind}`,
          kind: "news" as const,
          title: failed ? `${run.name} non riuscito su ${watch.repository}` : `${run.name} di nuovo a posto su ${watch.repository}`,
          detail: run.branch,
          at: new Date(at).toISOString(),
          url: runUrl(watch.repository, run.id),
          ...(failed ? { prompt: italianReview(watch.repository, run.id) } : {}),
        };
      }));
  }

  async homeOverview({ userId, signal }: HomeContext): Promise<HomeOverview | undefined> {
    if (!this.ownerId || userId !== this.ownerId || signal?.aborted) return;

    const { watches } = await this.read();

    return overviewOf(watches);
  }

  private async snapshot() {
    const state = this.ownerId ? await this.read() : undefined;

    return {
      configured: Boolean(this.ownerId),
      listening: Boolean(this.listener),
      defaultMinutes: this.defaultMinutes,
      outputChannel: this.outputChannel,
      retryAt: state?.retryAt ?? 0,
      watches: state?.watches.map(visible) ?? [],
    };
  }

  async microfrontendData() {
    const update = async (input: GuardianInput) => {
      const response = await this.request(input);
      if (!response.success) throw new Error(response.error.message);

      return this.snapshot();
    };

    return {
      ...await this.snapshot(),
      actions: {
        refresh: () => this.snapshot(),
        add: async (input: Omit<GuardianInput, "action" | "id">) => {
          if (!input || typeof input !== "object" || "action" in input || "id" in input) throw new Error("Invalid watch fields.");

          return update({ ...input, action: "add" });
        },
        check: (id: string) => update({ action: "check", id }),
        schedule: (id: string, intervalMinutes: number, notify: boolean) =>
          update({ action: "schedule", id, intervalMinutes, notify }),
        remove: (id: string) => update({ action: "remove", id }),
      },
    };
  }
}

export type GuardianData = Awaited<ReturnType<GitHubGuardian["microfrontendData"]>>;
