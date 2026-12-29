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

interface Outcome {
  status: Response | "used" | "expired";
  decidedAt: number;
  usedAt?: number;
}

export type ApprovalItem = RequestDetails & { fingerprintPrefix: string };
export type HistoryItem = ApprovalItem & Outcome;
type Ticket = RequestDetails & DatabaseRecord & { userId: string; fingerprint: string };
type Decision = Ticket & Outcome;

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
    ttlMs: number,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    await this.#init();
    const { userId, fingerprint } = request;
    const where = { userId, fingerprint };
    const [ticket] = await this.database.get<Ticket>("requests", { where });

    if (signal?.aborted) return { status: "denied", reason: "Request cancelled." };

    if (ticket && ticket.expiresAt > Date.now()) {
      return this.#retry(ticket, signal);
    }

    if (ticket) await this.#expire(ticket);

    const createdAt = Date.now();
    const id = randomUUID();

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

      if (!await this.database.get("history", ticket.id)) pending.push(publicItem(ticket));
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

    return rows.map((row) => ({
      ...publicItem(row),
      status: row.status === "granted" && row.expiresAt <= Date.now() ? "expired" : row.status,
      decidedAt: row.decidedAt,
      ...(row.usedAt ? { usedAt: row.usedAt } : {}),
    }));
  }
}

function publicItem(ticket: Ticket): ApprovalItem {
  return {
    id: ticket.id,
    capabilityId: ticket.capabilityId,
    description: ticket.description,
    fingerprintPrefix: ticket.fingerprint.slice(0, 12),
    createdAt: ticket.createdAt,
    expiresAt: ticket.expiresAt,
  };
}
