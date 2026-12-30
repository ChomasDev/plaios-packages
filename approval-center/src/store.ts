import { randomUUID } from "node:crypto";
import type {
  ApprovalDecision,
  Database,
  DatabaseRecord,
  DatabaseStructure,
} from "@plaios/core/domain";

interface RequestDetails {
  id: string;
  capabilityId: string;
  description: string;
  createdAt: number;
  expiresAt: number;
}

export type Response = "granted" | "denied";

/** What the owner reads before deciding, and what "always" would cover. */
export interface RequestSubject {
  preview?: string;
  scope?: { fingerprint: string; label: string };
}

interface Outcome {
  status: Response | "used" | "expired";
  decidedAt: number;
  usedAt?: number;
}

export type ApprovalItem = RequestDetails & {
  fingerprintPrefix: string;
  /** The exact action, when the capability can describe it. */
  preview?: string;
  /** Present when the owner can also allow it permanently. */
  scopeLabel?: string;
};
export type HistoryItem = ApprovalItem & Outcome;

/** A permanent permission. */
export interface PermissionItem {
  id: string;
  capabilityId: string;
  label: string;
  createdAt: number;
  lastUsedAt?: number;
}

type Permission = PermissionItem & DatabaseRecord & { userId: string; fingerprint: string };
type Details = DatabaseRecord & {
  id: string;
  createdAt: number;
  preview?: string;
  scope?: string;
  scopeLabel?: string;
};
type Ticket = RequestDetails & DatabaseRecord & { userId: string; fingerprint: string };
type Decision = Ticket & Outcome;

const DETAILS_MS = 30 * 24 * 60 * 60 * 1_000;

const columns = {
  id: { type: "string", required: true },
  userId: { type: "string", required: true },
  fingerprint: { type: "string", required: true },
  capabilityId: { type: "string", required: true },
  description: { type: "string", required: true },
  createdAt: { type: "number", required: true },
  expiresAt: { type: "number", required: true },
} as const;

const structure: DatabaseStructure = {
  tables: {
    requests: {
      columns,
      indexes: [
        { columns: ["userId", "fingerprint"], unique: true },
        { columns: ["userId", "expiresAt"] },
      ],
    },
    history: {
      columns: {
        ...columns,
        status: { type: "string", required: true },
        decidedAt: { type: "number", required: true },
        usedAt: { type: "number" },
      },
      indexes: [{ columns: ["userId", "decidedAt"] }],
    },
    // In tables of their own: a database that already exists gets no new columns.
    details: {
      columns: {
        id: { type: "string", required: true },
        createdAt: { type: "number", required: true },
        preview: { type: "string" },
        scope: { type: "string" },
        scopeLabel: { type: "string" },
      },
      indexes: [{ columns: ["createdAt"] }],
    },
    permissions: {
      columns: {
        id: { type: "string", required: true },
        userId: { type: "string", required: true },
        fingerprint: { type: "string", required: true },
        capabilityId: { type: "string", required: true },
        label: { type: "string", required: true },
        createdAt: { type: "number", required: true },
        lastUsedAt: { type: "number" },
      },
      indexes: [{ columns: ["userId", "fingerprint"], unique: true }],
    },
  },
};

export class ApprovalStore {
  #ready?: Promise<void>;

  constructor(private readonly database: Database) {}

  async #init() {
    this.#ready ??= this.database.init(structure).catch((error: unknown) => {
      this.#ready = undefined;
      throw error;
    });

    await this.#ready;
  }

  async authorize(
    request: Pick<Ticket, "userId" | "fingerprint" | "capabilityId" | "description">,
    { preview, scope }: RequestSubject,
    ttlMs: number,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    await this.#init();
    const { userId, fingerprint } = request;
    const where = { userId, fingerprint };
    const [ticket] = await this.database.get<Ticket>("requests", { where });

    if (signal?.aborted) return { status: "denied", reason: "Request cancelled." };

    const current = ticket && ticket.expiresAt > Date.now() ? await this.#retry(ticket, signal) : undefined;

    if (current && current.status !== "pending") return current;

    if (scope && await this.#isPermitted(userId, scope.fingerprint)) return { status: "allowed" };

    if (current) return current;

    if (ticket) await this.#expire(ticket);

    const createdAt = Date.now();
    const id = randomUUID();

    // First, so the owner never finds a request that cannot be read.
    await this.#describe({
      id,
      createdAt,
      ...(preview && { preview }),
      ...(scope && { scope: scope.fingerprint, scopeLabel: scope.label }),
    });

    try {
      await this.database.add<Ticket>("requests", {
        ...request,
        id,
        createdAt,
        expiresAt: createdAt + ttlMs,
      });
    } catch (error) {
      // A concurrent first call can already have reserved this fingerprint.
      const [existing] = await this.database.get<Ticket>("requests", { where });
      await this.database.delete("details", id);

      if (!existing) throw error;

      return { status: "pending", approvalId: existing.id };
    }

    return { status: "pending", approvalId: id };
  }

  async #retry(ticket: Ticket, signal?: AbortSignal): Promise<ApprovalDecision> {
    const { id, userId, fingerprint, expiresAt } = ticket;
    const decision = await this.database.get<Decision>("history", id);

    if (!decision) return { status: "pending", approvalId: id };

    if (decision.status === "denied") {
      return { status: "denied", reason: "The owner declined this request." };
    }

    if (
      decision.status !== "granted" || decision.userId !== userId ||
      decision.fingerprint !== fingerprint || expiresAt <= Date.now() || signal?.aborted
    ) {
      return { status: "denied", reason: "Approval unavailable." };
    }

    // One conditional DELETE determines the winner, even across SQLite connections.
    const removed = await this.database.delete("requests", { where: { id, userId, fingerprint } });
    const usedAt = Date.now();

    if (removed !== 1 || usedAt >= expiresAt) {
      return { status: "denied", reason: "Approval already used or expired." };
    }

    const saved = await this.database.update<Decision>("history", id, { status: "used", usedAt });

    if (!saved || expiresAt <= Date.now() || signal?.aborted) {
      return { status: "denied", reason: "Approval unavailable." };
    }

    return { status: "allowed" };
  }

  async #isPermitted(userId: string, fingerprint: string): Promise<boolean> {
    const [permission] = await this.database.get<Permission>("permissions", { where: { userId, fingerprint } });

    if (!permission) return false;

    // Revoked in the meantime: there is no row left to update.
    return Boolean(await this.database.update<Permission>("permissions", permission.id, { lastUsedAt: Date.now() }));
  }

  /** Keeps what the owner reads for a month, then forgets it: commands can hold private data. */
  async #describe(details: Details) {
    const oldest = await this.database.get<Details>("details", {
      orderBy: [{ field: "createdAt" }],
      limit: 20,
    });

    for (const { id, createdAt } of oldest) {
      if (createdAt < details.createdAt - DETAILS_MS) await this.database.delete("details", id);
    }

    await this.database.add("details", details);
  }

  /**
   * Turns a request the owner just granted into a permanent permission.
   * Resolves to the other waiting requests it covers, granted with it.
   */
  async permit(userId: string, requestId: string): Promise<string[]> {
    const decision = await this.database.get<Decision>("history", requestId);
    const details = await this.database.get<Details>("details", requestId);

    if (decision?.userId !== userId || !details?.scope || !details.scopeLabel) {
      throw new Error("This request cannot be allowed permanently.");
    }

    const fingerprint = details.scope;
    const [existing] = await this.database.get<Permission>("permissions", { where: { userId, fingerprint } });

    if (!existing) {
      await this.database.add<Permission>("permissions", {
        id: randomUUID(),
        userId,
        fingerprint,
        capabilityId: decision.capabilityId,
        label: details.scopeLabel,
        createdAt: Date.now(),
      });
    }

    const covered: string[] = [];

    for (const { id } of await this.pending(userId)) {
      const other = await this.database.get<Details>("details", id);

      if (other?.scope === fingerprint && await this.respond(userId, id, "granted")) covered.push(id);
    }

    return covered;
  }

  async permissions(userId: string): Promise<PermissionItem[]> {
    await this.#init();
    const rows = await this.database.get<Permission>("permissions", {
      where: { userId },
      orderBy: [{ field: "createdAt", direction: "desc" }],
    });

    return rows.map(({ id, capabilityId, label, createdAt, lastUsedAt }) => ({
      id,
      capabilityId,
      label,
      createdAt,
      ...(lastUsedAt ? { lastUsedAt } : {}),
    }));
  }

  async revoke(userId: string, id: string): Promise<boolean> {
    await this.#init();

    return await this.database.delete("permissions", { where: { id, userId } }) === 1;
  }

  /** Whether "always" is one of the answers to this request. */
  async canPermit(id: string): Promise<boolean> {
    await this.#init();

    return Boolean((await this.database.get<Details>("details", id))?.scope);
  }

  async respond(userId: string, id: string, status: Response): Promise<boolean> {
    await this.#init();
    const ticket = await this.database.get<Ticket>("requests", id);
    const decidedAt = Date.now();

    if (!ticket || ticket.userId !== userId || ticket.expiresAt <= decidedAt) return false;

    return this.#record({ ...ticket, status, decidedAt });
  }

  async #record(decision: Decision): Promise<boolean> {
    try {
      // The primary key prevents a second owner response, even from a stale browser tab.
      await this.database.add("history", decision);

      return true;
    } catch (error) {
      if (await this.database.get("history", decision.id)) return false;

      throw error;
    }
  }

  async #expire(ticket: Ticket) {
    if (!await this.database.get("history", ticket.id)) {
      await this.#record({ ...ticket, status: "expired", decidedAt: ticket.expiresAt });
    }

    await this.database.delete("requests", ticket.id);
  }

  async pending(userId: string, archiveExpired = false): Promise<ApprovalItem[]> {
    await this.#init();
    const tickets = await this.database.get<Ticket>("requests", {
      where: { userId },
      orderBy: [{ field: "expiresAt", direction: "desc" }],
    });
    const pending: ApprovalItem[] = [];

    for (const ticket of tickets) {
      if (ticket.expiresAt <= Date.now()) {
        if (!archiveExpired) break;

        await this.#expire(ticket);
        continue;
      }

      if (!await this.database.get("history", ticket.id)) pending.push(await this.#item(ticket));
    }

    return pending.reverse();
  }

  async history(userId: string): Promise<HistoryItem[]> {
    await this.#init();
    const rows = await this.database.get<Decision>("history", {
      where: { userId },
      orderBy: [{ field: "decidedAt", direction: "desc" }],
      limit: 50,
    });

    return Promise.all(rows.map(async (row) => ({
      ...await this.#item(row),
      status: row.status === "granted" && row.expiresAt <= Date.now() ? "expired" : row.status,
      decidedAt: row.decidedAt,
      ...(row.usedAt ? { usedAt: row.usedAt } : {}),
    })));
  }

  async #item(ticket: Ticket): Promise<ApprovalItem> {
    const details = await this.database.get<Details>("details", ticket.id);

    return {
      id: ticket.id,
      capabilityId: ticket.capabilityId,
      description: ticket.description,
      fingerprintPrefix: ticket.fingerprint.slice(0, 12),
      createdAt: ticket.createdAt,
      expiresAt: ticket.expiresAt,
      ...(details?.preview && { preview: details.preview }),
      ...(details?.scopeLabel && { scopeLabel: details.scopeLabel }),
    };
  }
}
