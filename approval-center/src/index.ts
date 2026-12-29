import type {
  ApprovalDecision,
  ApprovalGate,
  ApprovalRequest,
  Database,
  EventBus,
  HomeContext,
  HomeContributor,
  HomeItem,
  MainContext,
  MainContributor,
  MainSummary,
} from "@plaios/core/domain";
import { fingerprint } from "./fingerprint.js";
import { describeRequest, italianLabel, needsApproval, parseIds } from "./policy.js";
import {
  ApprovalStore,
  type ApprovalItem,
  type HistoryItem,
  type Response,
} from "./store.js";

export interface ApprovalCenterOptions {
  database: Database;
  ownerId?: string;
  events?: EventBus;
  protectedCapabilityIds?: string | readonly string[];
  ttlSeconds?: number | string;
}

export interface ApprovalSnapshot {
  configured: boolean;
  pending: readonly ApprovalItem[];
  history: readonly HistoryItem[];
  warning?: string;
}

export interface ApprovalDashboard extends ApprovalSnapshot {
  actions?: {
    refresh(): Promise<ApprovalSnapshot>;
    grant(id: string): Promise<ApprovalSnapshot>;
    deny(id: string): Promise<ApprovalSnapshot>;
  };
}

class ApprovalError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export class ApprovalCenter implements ApprovalGate, MainContributor, HomeContributor {
  readonly #ownerId?: string;
  readonly #events?: EventBus;
  readonly #protected: ReadonlySet<string>;
  readonly #ttlMs: number;
  readonly #store: ApprovalStore;

  constructor(options: ApprovalCenterOptions) {
    if (!options.database) {
      throw new ApprovalError("DATABASE_REQUIRED", "Approval center requires a database.");
    }

    const rawTtl = options.ttlSeconds ?? 600;
    const ttl = typeof rawTtl === "string" ? Number(rawTtl) : rawTtl;

    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 86_400) {
      throw new ApprovalError("INVALID_TTL", "ttlSeconds must be an integer from 1 to 86400.");
    }

    const owner = options.ownerId?.trim();

    if (owner && !/^(?:guest|anon|anonymous)$/i.test(owner)) this.#ownerId = owner;

    this.#events = options.events;
    this.#protected = parseIds(options.protectedCapabilityIds);
    this.#ttlMs = ttl * 1_000;
    this.#store = new ApprovalStore(options.database);
  }

  async authorize(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (!needsApproval(request, this.#protected)) return { status: "allowed" };

    const { userId, metadata, signal } = request.context;

    if (
      !this.#ownerId || userId !== this.#ownerId || metadata?.anonymous === true ||
      (metadata?.guest !== undefined && metadata.guest !== false)
    ) {
      return { status: "denied", reason: "This action requires the authenticated owner." };
    }

    let digest: string;

    try {
      digest = fingerprint(request);
    } catch {
      return { status: "denied", reason: "Approval requires valid JSON arguments." };
    }

    try {
      return await this.#store.authorize({
        userId,
        fingerprint: digest,
        capabilityId: request.manifest.id.slice(0, 128),
        description: describeRequest(request),
      }, this.#ttlMs, signal);
    } catch {
      return { status: "denied", reason: "The approval database is unavailable." };
    }
  }

  async mainSummary({ userId, locale }: MainContext): Promise<MainSummary> {
    const it = locale === "it";
    const title = it ? "Approvazioni" : "Approval center";

    if (!this.#ownerId || userId !== this.#ownerId) return { title, status: "idle" };

    const pending = await this.#store.pending(userId);

    return {
      title,
      ...(it && {
        icon: "shield-check",
        description: pending.length
          ? "Approva o rifiuta le richieste in attesa."
          : "Nessuna richiesta da approvare.",
      }),
      status: pending.length ? "attention" : "idle",
      metrics: [{ label: it ? "In attesa" : "Pending", value: pending.length }],
      items: pending.slice(0, 5).map(({ id, capabilityId, description, expiresAt }) => ({
        id,
        title: capabilityId,
        ...(it && { time: { at: new Date(expiresAt).toISOString(), label: "Scade il" } }),
        detail: it
          ? `Scade alle ${new Date(expiresAt).toLocaleTimeString("it-IT", { timeZone: "UTC" })} UTC`
          : description,
      })),
    };
  }

  async homeItems({ userId }: HomeContext): Promise<HomeItem[]> {
    if (!this.#ownerId || userId !== this.#ownerId) return [];

    const pending = await this.#store.pending(userId);

    return pending.map(({ id, capabilityId, expiresAt }) => {
      const label = italianLabel(capabilityId);

      return {
        id,
        kind: "todo",
        title: `Approvare: ${label}`,
        detail: "Un agente aspetta il tuo permesso.",
        at: new Date(expiresAt).toISOString(),
        choices: [
          { id: "granted", label: "Approva", prompt: `Ho approvato la richiesta (${label}): riprova ora.` },
          { id: "denied", label: "Rifiuta" },
        ],
      };
    });
  }

  async settleHomeItem({ userId }: HomeContext, id: string, choice?: string): Promise<boolean> {
    if (!this.#ownerId || userId !== this.#ownerId) return false;

    if (choice !== "granted" && choice !== "denied") return false;

    await this.#respond(userId, id, choice);

    return true;
  }

  // The host authenticates the owner before serving data or invoking a bridge action.
  async microfrontendData(): Promise<ApprovalDashboard> {
    const owner = this.#ownerId;

    if (!owner) return { configured: false, pending: [], history: [] };

    return {
      ...await this.#snapshot(owner),
      actions: {
        refresh: () => this.#snapshot(owner),
        grant: (id) => this.#respond(owner, id, "granted"),
        deny: (id) => this.#respond(owner, id, "denied"),
      },
    };
  }

  async #snapshot(owner: string): Promise<ApprovalSnapshot> {
    return {
      configured: true,
      pending: await this.#store.pending(owner, true),
      history: await this.#store.history(owner),
    };
  }

  async #respond(userId: string, id: string, status: Response): Promise<ApprovalSnapshot> {
    if (
      typeof id !== "string" || id.length !== 36 ||
      !await this.#store.respond(userId, id, status)
    ) {
      throw new ApprovalError("APPROVAL_UNAVAILABLE", "Request unavailable. Refresh the queue.");
    }

    let warning: string | undefined;

    try {
      await this.#events?.publish({
        type: `approval.${status}`,
        userId,
        data: { approvalId: id },
      });
    } catch {
      warning = "Decision saved. The event could not be delivered.";
    }

    return { ...await this.#snapshot(userId), warning };
  }
}
