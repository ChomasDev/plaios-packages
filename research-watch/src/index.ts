import { randomUUID } from "node:crypto";
import type {
  Capability, CapabilityCatalog, CapabilityExecutionContext, CapabilityResult,
  Database, DatabaseRecord, DatabaseStructure, EventBus, InputInterface, InputListener,
  HomeContext, HomeContributor, HomeItem, MainContext, MainContributor, MainSummary,
} from "@plaios/core/domain";
import {
  docs, manifest, maxMinutes, maxTopics, minMinutes, validFields,
  type ResearchInput, type ResearchOutput, type Topic,
} from "./manifest.js";
import { ResearchError, searchTopic, selectSources, topicName } from "./search.js";

export type { ResearchInput, ResearchOutput, Source, Topic } from "./manifest.js";

export interface ResearchWatchOptions {
  database: Database;
  capabilityDiscovery?: CapabilityCatalog;
  ownerId?: string;
  events?: EventBus;
  outputChannel?: string;
  intervalMinutes?: number;
}

type StoredTopic = Topic & { seen: string[] };
type Result = CapabilityResult<ResearchOutput>;

interface State extends DatabaseRecord {
  id: string;
  topics: StoredTopic[];
  alertedAt: number;
}

const minute = 60_000;
const alertCooldown = 30 * minute;
const newsAge = 3 * 24 * 60 * minute;
const structure: DatabaseStructure = {
  tables: {
    research: {
      columns: {
        id: { type: "string", required: true },
        topics: { type: "json", required: true },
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
    throw new ResearchError("VALIDATION_ERROR", "Choose 0 for manual searches or an interval of 30–10080 minutes.");
  }

  if (typeof notify !== "boolean" || (notify && !intervalMinutes)) {
    throw new ResearchError("VALIDATION_ERROR", "Alerts require a periodic search.");
  }

  const nextCheckAt = intervalMinutes ? Date.now() + intervalMinutes * minute : null;

  return { intervalMinutes, notify, nextCheckAt };
}

function visible({ seen, ...topic }: StoredTopic): Topic {
  return topic;
}

export class ResearchWatch implements InputInterface, Capability<ResearchInput, ResearchOutput>, MainContributor, HomeContributor {
  readonly channel = "research-watch";
  readonly manifest = manifest;
  private readonly database: Database;
  private readonly events?: EventBus;
  private readonly outputChannel: string;
  private readonly ownerId: string;
  private readonly discovery?: CapabilityCatalog;
  private readonly defaultMinutes: number;
  private ready?: Promise<void>;
  private pending?: Promise<Result>;
  private lifetime = new AbortController();
  private listener?: InputListener;
  private timer?: NodeJS.Timeout;

  constructor(options: ResearchWatchOptions) {
    if (!options.database) throw new Error("Research Watch requires a database.");

    const owner = options.ownerId?.trim() ?? "";
    this.ownerId = /^(?:guest|anonymous|anon)$/i.test(owner) ? "" : owner;
    this.database = options.database;
    this.events = options.events;
    this.outputChannel = options.outputChannel?.trim() ?? "telegram";

    if (!/^[\w][\w.-]{0,63}$/.test(this.outputChannel)) {
      throw new Error("Provide a valid private output channel.");
    }

    this.discovery = options.capabilityDiscovery;

    this.defaultMinutes = schedule(options.intervalMinutes ?? 0, false).intervalMinutes;
  }

  docs() { return docs; }
  uiComponents() { return []; }

  private async read(): Promise<State> {
    try {
      this.ready ??= this.database.init(structure);
      await this.ready;

      return await this.database.get<State>("research", this.ownerId)
        ?? { id: this.ownerId, topics: [], alertedAt: 0 };
    } catch {
      this.ready = undefined;
      throw new Error("Could not access the Research Watch database.");
    }
  }

  private async save(state: State) {
    await this.database.set("research", this.ownerId, state);
    this.plan(state);
  }

  async start(listener: InputListener): Promise<void> {
    if (this.listener) throw new Error("Research Watch is already listening.");

    const { signal } = this.lifetime;
    this.listener = listener;

    try {
      if (this.ownerId) this.plan(await this.read());

      if (signal.aborted) return;

      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    } catch {
      await this.stop();
      throw new Error("Research Watch could not load its topics.");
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

  private plan({ topics }: State) {
    clearInterval(this.timer);
    if (!this.listener) return;

    const next = topics.filter((item) => item.nextCheckAt !== null)
      .sort((a, b) => a.nextCheckAt! - b.nextCheckAt!)[0];
    if (!next) return;

    let due = next.nextCheckAt!;
    this.timer = setInterval(() => {
      if (this.pending || Date.now() < due) return;

      // A failed database write must not trigger repeated paid searches.
      due = Date.now() + next.intervalMinutes * minute;
      void this.request({ action: "check", id: next.id }, true);
    }, minute / 2);
    this.timer.unref?.();
  }

  async execute(input: ResearchInput, context: CapabilityExecutionContext): Promise<Result> {
    if (!this.ownerId || context.userId !== this.ownerId || context.metadata?.guest || context.metadata?.anonymous) {
      return failure("OWNER_REQUIRED", "Only the configured owner can manage Research Watch.");
    }

    return this.request(input, false, context.signal);
  }

  private async request(input: ResearchInput, scheduled = false, signal?: AbortSignal): Promise<Result> {
    if (!this.ownerId) return failure("OWNER_REQUIRED", "Set AGENT_OS_USER_ID to manage Research Watch.");

    if (this.pending) return failure("BUSY", "A Research Watch operation is already in progress.");

    const active = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    this.pending = this.apply(input, scheduled, active).catch((error: unknown) => {
      if (error instanceof ResearchError) return failure(error.code, error.message);

      return failure("STORAGE_ERROR", "Could not access the Research Watch database.");
    });

    try {
      return await this.pending;
    } finally {
      this.pending = undefined;
    }
  }

  private async apply(input: ResearchInput, scheduled: boolean, signal: AbortSignal): Promise<Result> {
    if (!validFields(input)) {
      return failure("VALIDATION_ERROR", "Use the documented Research Watch fields.");
    }

    if (signal.aborted) return failure("ABORTED", "Operation cancelled.");

    const state = await this.read();
    if (signal.aborted) return failure("ABORTED", "Operation cancelled.");

    if (input.action === "list") {
      const topics = state.topics.map(({ sources, seen, ...summary }) => summary);

      return { success: true, data: { topics } };
    }

    if (input.action === "add") {
      const name = topicName(input.topic);
      const timing = schedule(input.intervalMinutes ?? this.defaultMinutes, input.notify ?? false);
      if (state.topics.length >= maxTopics) {
        return failure("TOPIC_LIMIT", `Keep up to ${maxTopics} research topics.`);
      }

      if (state.topics.some((item) => item.topic.toLowerCase() === name.toLowerCase())) {
        return failure("DUPLICATE_TOPIC", "This topic is already being watched.");
      }

      const topic: StoredTopic = {
        id: randomUUID(),
        topic: name,
        ...timing,
        checkedAt: null,
        lastError: null,
        sources: [],
        seen: [],
      };
      state.topics.push(topic);
      await this.save(state);

      return { success: true, data: { topic: visible(topic) } };
    }

    const topic = state.topics.find((item) => item.id === input.id);
    if (!topic) return failure("NOT_FOUND", "Choose a saved research topic.");

    switch (input.action) {
      case "show":
        return { success: true, data: { topic: visible(topic) } };
      case "check":
        return this.check(state, topic, scheduled, signal);
      case "schedule":
        Object.assign(topic, schedule(input.intervalMinutes ?? NaN, input.notify ?? false));
        await this.save(state);
        return { success: true, data: { topic: visible(topic) } };
      case "remove":
        state.topics = state.topics.filter((item) => item.id !== topic.id);
        await this.save(state);
        return { success: true, data: {} };
      default:
        return failure("VALIDATION_ERROR", "Unknown Research Watch action.");
    }
  }

  private async check(state: State, topic: StoredTopic, scheduled: boolean, signal: AbortSignal): Promise<Result> {
    let items;
    try {
      items = await searchTopic(this.discovery, topic.topic, this.ownerId, signal);
    } catch (error) {
      if (signal.aborted) return failure("ABORTED", "Search cancelled.");

      if (!(error instanceof ResearchError)) throw error;

      topic.lastError = error.message;
      topic.checkedAt = Date.now();
      Object.assign(topic, schedule(topic.intervalMinutes, topic.notify));
      await this.save(state);

      return failure(error.code, error.message);
    }

    if (signal.aborted) return failure("ABORTED", "Search cancelled.");

    const now = Date.now();
    const { newSources, seen } = selectSources(items, topic.topic, topic.seen, now);
    Object.assign(topic, schedule(topic.intervalMinutes, topic.notify), {
      checkedAt: now,
      lastError: null,
      sources: [...newSources, ...topic.sources].slice(0, 30),
      seen,
    });
    const alert = scheduled && topic.notify && newSources.length > 0 &&
      (!state.alertedAt || now - state.alertedAt >= alertCooldown);
    if (alert) state.alertedAt = now;

    // Save fingerprints and the alert budget before notifying the host.
    await this.save(state);

    if (newSources.length && !signal.aborted) await this.announce(topic.id, newSources.length, alert);

    return { success: true, data: { topic: visible(topic), newSources } };
  }

  private async announce(watchId: string, newSources: number, alert: boolean) {
    const data = { watchId, newSources };

    try {
      await this.events?.publish({
        type: "research.changed",
        userId: this.ownerId,
        correlationId: watchId,
        data,
      });
    } catch {
      console.warn("[research-watch] Could not publish the saved discoveries.");
    }

    if (!alert || !this.listener) return;

    try {
      await this.listener({
        id: randomUUID(),
        channel: this.channel,
        sessionId: `research-watch-${watchId}`,
        userId: this.ownerId,
        createdAt: new Date(),
        text: `Research Watch saved ${newSources} new ${newSources === 1 ? "source" : "sources"}. ` +
          "The citations are available in the Research Watch reading list.",
        metadata: {
          notificationOnly: true,
          proactive: true,
          preferredOutputChannel: this.outputChannel,
          ...data,
        },
      });
    } catch {
      console.warn("[research-watch] Could not deliver the scheduled alert.");
    }
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const title = "Research Watch";

    if (!this.ownerId || userId !== this.ownerId || signal?.aborted) return { title, status: "idle" };

    const it = locale === "it";
    const { topics } = await this.read();
    const items = topics.map((topic) => {
      const count = topic.sources.length;
      const saved = it ? (count === 1 ? "1 fonte salvata" : `${count} fonti salvate`)
        : `${count} ${count === 1 ? "source" : "sources"} saved`;
      const unchecked = it ? "Prima ricerca da eseguire." : "Not checked yet";
      const error = it && topic.lastError ? "Ultima ricerca non riuscita." : topic.lastError;

      return {
        id: topic.id,
        title: topic.topic,
        detail: error ?? (topic.checkedAt === null ? unchecked : saved),
        status: topic.lastError ? "attention" : count ? "ok" : "idle",
      };
    });
    const attention = topics.some((item) => item.lastError);
    const total = topics.reduce((sum, item) => sum + item.sources.length, 0);

    return {
      title,
      ...(it && {
        icon: "telescope",
        description: topics.length
          ? "Consulta le fonti salvate per argomento."
          : "Aggiungi un argomento per cercare nuove fonti.",
      }),
      status: attention ? "attention" : total ? "ok" : "idle",
      metrics: [
        { label: it ? "Argomenti" : "Topics", value: topics.length },
        { label: it ? "Fonti" : "Sources", value: total },
      ],
      items: items.sort((a, b) => a.status.localeCompare(b.status)).slice(0, 5),
    };
  }

  async homeItems({ userId, signal }: HomeContext): Promise<HomeItem[]> {
    if (!this.ownerId || userId !== this.ownerId || signal?.aborted) return [];

    const { topics } = await this.read();

    return topics.flatMap(({ id, topic, sources }) => {
      const fresh = sources.filter(({ foundAt }) => Date.now() - foundAt < newsAge);
      const [latest] = fresh;
      if (!latest) return [];

      return [{
        // A later search with new sources is news again.
        id: `${id}-${latest.foundAt}`,
        kind: "news" as const,
        title: fresh.length === 1 ? latest.title : `${fresh.length} fonti nuove su ${topic}`,
        detail: fresh.length === 1 ? topic : fresh.slice(0, 3).map(({ title }) => title).join(" · ").slice(0, 300),
        at: new Date(latest.foundAt).toISOString(),
        ...(fresh.length === 1 ? { url: latest.url } : {}),
        prompt: `Riassumi le novità su ${topic} dalle fonti salvate in Research Watch.`,
      }];
    });
  }

  private async snapshot() {
    const state = this.ownerId ? await this.read() : undefined;

    return {
      configured: Boolean(this.ownerId),
      listening: Boolean(this.listener),
      defaultMinutes: this.defaultMinutes,
      outputChannel: this.outputChannel,
      topics: state?.topics.map(visible) ?? [],
    };
  }

  async microfrontendData() {
    const update = async (input: ResearchInput) => {
      const response = await this.request(input);
      if (!response.success) throw new Error(response.error.message);

      return this.snapshot();
    };

    return {
      ...await this.snapshot(),
      actions: {
        refresh: () => this.snapshot(),
        add: async (input: Omit<ResearchInput, "action" | "id">) => {
          if (!input || typeof input !== "object" || "action" in input || "id" in input) throw new Error("Invalid topic fields.");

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

export type ResearchData = Awaited<ReturnType<ResearchWatch["microfrontendData"]>>;
