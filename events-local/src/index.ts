import { AsyncLocalStorage } from "node:async_hooks";
import type {
  DomainEvent,
  EventBus,
  EventBusProvider,
  EventHandler,
  EventInput,
  MainContext,
  MainContributor,
  MainSummary,
} from "@plaios/core";
import { outcome, type Activity, type Delivery, type EventsDashboard } from "./activity.js";
import { checkId, checkName, EventBusError, prepareEvent } from "./event.js";

export { EventBusError } from "./event.js";
export type { EventsDashboard } from "./activity.js";

const HISTORY_LIMIT = 100;
const SUMMARY_LIMIT = 5;
const MAX_CHAIN_DEPTH = 8;
const MAX_CHAIN_EVENTS = 128;

interface Chain {
  depth: number;
  budget: { remaining: number };
}

interface Subscription {
  type: string;
  handler: EventHandler;
}

export interface LocalEventBusOptions {
  ownerId?: string;
}

function italianOutcome({ delivered, failed, pending }: Delivery) {
  const counts = [
    delivered && `${delivered} ${delivered === 1 ? "consegna" : "consegne"}`,
    failed && `${failed} ${failed === 1 ? "errore" : "errori"}`,
    pending && `${pending} in attesa`,
  ];

  return counts.filter(Boolean).join(", ") || "Nessun destinatario";
}

export class LocalEventBus implements EventBusProvider, MainContributor {
  readonly #ownerId?: string;
  readonly #subscriptions = new Set<Subscription>();
  readonly #chain = new AsyncLocalStorage<Chain>();
  #activity: Activity = { published: 0, delivered: 0, failed: 0, recent: [] };
  #closed = false;

  constructor({ ownerId }: LocalEventBusOptions = {}) {
    checkId(ownerId);
    this.#ownerId = ownerId;
  }

  scope(source: string): EventBus {
    this.#assertOpen();
    checkName(source);

    return Object.freeze<EventBus>({
      publish: (event) => this.#publish(source, event),
      subscribe: (type, handler) => this.subscribe(type, handler),
    });
  }

  publish(input: EventInput): Promise<void> {
    return this.#publish("events:main", input);
  }

  subscribe(type: string, handler: EventHandler): () => void {
    this.#assertOpen();

    if (type !== "*") checkName(type);

    if (typeof handler !== "function") {
      throw new EventBusError("EVENT_INVALID_HANDLER");
    }

    const subscription = { type, handler };
    this.#subscriptions.add(subscription);

    return () => { this.#subscriptions.delete(subscription); };
  }

  async #publish(source: string, input: EventInput): Promise<void> {
    this.#assertOpen();
    const parent = this.#chain.getStore();
    const depth = (parent?.depth ?? 0) + 1;
    const budget = parent?.budget ?? { remaining: MAX_CHAIN_EVENTS };

    if (depth > MAX_CHAIN_DEPTH || !budget.remaining) {
      throw new EventBusError("EVENT_CHAIN_LIMIT");
    }

    const { header, copy } = prepareEvent(input, source);
    budget.remaining--;

    const matches = [...this.#subscriptions].filter(
      ({ type }) => type === "*" || type === header.type,
    );
    const row = this.#record(header, matches.length);

    if (!matches.length) return;

    // Let sibling handlers start before delivering any events they publish.
    await Promise.resolve();

    if (this.#closed) return;

    const deliveries = this.#chain.run({ depth, budget }, () =>
      matches.map((subscription) => this.#deliver(subscription, copy, row)),
    );
    await Promise.all(deliveries);
  }

  async #deliver(subscription: Subscription, copy: () => DomainEvent, row?: Delivery) {
    if (!this.#subscriptions.has(subscription)) {
      if (row) row.pending--;

      return;
    }

    const { handler } = subscription;
    let result: "delivered" | "failed" = "delivered";

    try {
      await handler(copy());
    } catch {
      // Never retain an exception, which may contain the original application data.
      result = "failed";
    }

    if (!row || this.#closed) return;

    row.pending--;
    row[result]++;
    this.#activity[result]++;
  }

  #record({ id, at, source, type, userId }: Omit<DomainEvent, "data">, pending: number) {
    if (userId !== undefined && userId !== this.#ownerId) return;

    const row: Delivery = {
      id,
      at,
      source,
      type,
      pending,
      delivered: 0,
      failed: 0,
    };
    this.#activity.published++;
    this.#activity.recent.unshift(row);

    if (this.#activity.recent.length > HISTORY_LIMIT) this.#activity.recent.pop();

    return row;
  }

  microfrontendData(): EventsDashboard {
    return {
      ...structuredClone(this.#activity),
      queries: { refresh: async () => structuredClone(this.#activity) },
    };
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    signal?.throwIfAborted();
    const it = locale === "it";
    const title = it ? "Eventi locali" : "Local events";

    if (this.#ownerId !== undefined && this.#ownerId !== userId) {
      return { title, status: "idle", items: [], metrics: [] };
    }

    const { published, delivered, failed, recent } = this.#activity;
    const status = recent.some((row) => row.failed) ? "attention"
      : recent.some((row) => row.pending) ? "busy"
      : published ? "ok" : "idle";
    const description = published
      ? "Consegne degli eventi dall’avvio di PLAIOS."
      : "Nessun evento dall’avvio di PLAIOS.";

    return {
      title,
      ...(it && { icon: "radio" }),
      status,
      description: it ? description : "Event deliveries since this runtime started.",
      metrics: [
        { label: it ? "Pubblicati" : "Published", value: published },
        { label: it ? "Consegne" : "Delivered", value: delivered },
        { label: it ? "Errori" : "Failed", value: failed },
      ],
      items: recent.slice(0, SUMMARY_LIMIT).map((row) => ({
        id: row.id,
        title: row.type,
        ...(it && { time: { at: row.at, label: row.source } }),
        detail: `${row.source} · ${row.at}`,
        status: it ? italianOutcome(row) : outcome(row),
      })),
    };
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#subscriptions.clear();
    this.#chain.disable();
    this.#activity = { published: 0, delivered: 0, failed: 0, recent: [] };
  }

  #assertOpen() {
    if (this.#closed) {
      throw new EventBusError("EVENT_CLOSED");
    }
  }
}
