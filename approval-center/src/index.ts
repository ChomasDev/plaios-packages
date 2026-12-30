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
import { fingerprint, scopeFingerprint } from "./fingerprint.js";
import { describeRequest, italianLabel, needsApproval, parseIds, readable } from "./policy.js";
import {
  ApprovalStore,
  type ApprovalItem,
  type HistoryItem,
  type PermissionItem,
  type RequestSubject,
  type Response,
} from "./store.js";

/** The home shows a command whole. A longer one is read on the page before it can be allowed. */
const MAX_HOME_PREVIEW = 4_096;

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
  permissions: readonly PermissionItem[];
  warning?: string;
}

export interface ApprovalDashboard extends ApprovalSnapshot {
  actions?: {
    refresh(): Promise<ApprovalSnapshot>;
    grant(id: string): Promise<ApprovalSnapshot>;
    /** Grants the request and every later one that its scope covers. */
    always(id: string): Promise<ApprovalSnapshot>;
    deny(id: string): Promise<ApprovalSnapshot>;
    /** Takes back a permanent permission. */
    revoke(permissionId: string): Promise<ApprovalSnapshot>;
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
      }, subjectOf(request, userId), this.#ttlMs, signal);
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

    return pending.map((request) => ({
      id: request.id,
      kind: "todo",
      title: `Approvare: ${italianLabel(request.capabilityId)}`,
      at: new Date(request.expiresAt).toISOString(),
      ...homeQuestion(request),
    }));
  }

  async settleHomeItem({ userId }: HomeContext, id: string, choice?: string): Promise<boolean> {
    if (!this.#ownerId || userId !== this.#ownerId) return false;

    if (choice !== "granted" && choice !== "always" && choice !== "denied") return false;

    await this.#respond(userId, id, choice);

    return true;
  }

  // The host authenticates the owner before serving data or invoking a bridge action.
  async microfrontendData(): Promise<ApprovalDashboard> {
    const owner = this.#ownerId;

    if (!owner) return { configured: false, pending: [], history: [], permissions: [] };

    return {
      ...await this.#snapshot(owner),
      actions: {
        refresh: () => this.#snapshot(owner),
        grant: (id) => this.#respond(owner, id, "granted"),
        always: (id) => this.#respond(owner, id, "always"),
        deny: (id) => this.#respond(owner, id, "denied"),
        revoke: (id) => this.#revoke(owner, id),
      },
    };
  }

  async #snapshot(owner: string): Promise<ApprovalSnapshot> {
    return {
      configured: true,
      pending: await this.#store.pending(owner, true),
      history: await this.#store.history(owner),
      permissions: await this.#store.permissions(owner),
    };
  }

  async #revoke(owner: string, id: string): Promise<ApprovalSnapshot> {
    if (typeof id !== "string" || !await this.#store.revoke(owner, id)) {
      throw new ApprovalError("PERMISSION_UNAVAILABLE", "Permission unavailable. Refresh the list.");
    }

    return this.#snapshot(owner);
  }

  async #respond(userId: string, id: string, answer: Response | "always"): Promise<ApprovalSnapshot> {
    const status = answer === "always" ? "granted" : answer;

    if (
      typeof id !== "string" || id.length !== 36 ||
      (answer === "always" && !await this.#store.canPermit(id)) ||
      !await this.#store.respond(userId, id, status)
    ) {
      throw new ApprovalError("APPROVAL_UNAVAILABLE", "Request unavailable. Refresh the queue.");
    }

    const answered = [id];
    let warning: string | undefined;

    if (answer === "always") {
      try {
        answered.push(...await this.#store.permit(userId, id));
      } catch {
        warning = "Allowed this once. The permanent permission could not be saved.";
      }
    }

    for (const approvalId of answered) {
      try {
        await this.#events?.publish({
          type: `approval.${status}`,
          userId,
          data: { approvalId },
        });
      } catch {
        warning ??= "Decision saved. The event could not be delivered.";
      }
    }

    return { ...await this.#snapshot(userId), warning };
  }
}

function subjectOf({ manifest, subject }: ApprovalRequest, userId: string): RequestSubject {
  const preview = readable(subject?.preview);
  const label = readable(subject?.scope?.label);

  // Without the words for it, the owner cannot know what "always" would allow.
  if (!preview || !label || typeof subject?.scope?.key !== "string") return { preview };

  return {
    preview,
    scope: { fingerprint: scopeFingerprint(userId, manifest.id, subject.scope.key), label },
  };
}

function homeQuestion({ preview, scopeLabel }: ApprovalItem): Pick<HomeItem, "detail" | "code" | "choices"> {
  const once = { id: "granted", label: "Solo questa volta" };
  const always = { id: "always", label: "Sempre" };
  const no = { id: "denied", label: "Rifiuta" };

  if (!preview) return { detail: "Un agente aspetta il tuo permesso.", choices: [once, no] };

  if (preview.length > MAX_HOME_PREVIEW) {
    return { detail: "È molto lungo: aprilo in Approvazioni per leggerlo tutto e decidere.", choices: [no] };
  }

  if (!scopeLabel) return { code: preview, choices: [once, no] };

  return {
    code: preview,
    detail: scopeLabel === preview
      ? "«Sempre» vale solo per questo comando, scritto così."
      : `«Sempre» vale per ${scopeLabel}.`.slice(0, 1_024),
    choices: [once, always, no],
  };
}
