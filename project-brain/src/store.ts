import type { Database, DatabaseRecord, DatabaseStructure } from "@plaios/core/domain";

export interface Entry extends DatabaseRecord {
  id: string;
  owner: string;
  kind: "fact" | "decision" | "reminder";
  project: string | null;
  text: string;
  trigger: string | null;
  expiresAt: Date | null;
  cooldownHours: number | null;
  lastShown: Date | null;
  paused: boolean;
  createdAt: Date;
}

export interface Turn extends DatabaseRecord {
  id: string;
  owner: string;
  session: string;
  project: string | null;
  branchId: string;
  question: string;
  answer: string;
  recordedAt: Date;
}

const text = { type: "string", required: true } as const;
const datetime = { type: "datetime", required: true } as const;
const structure: DatabaseStructure = {
  tables: {
    entries: {
      columns: {
        id: text,
        owner: text,
        kind: text,
        project: { type: "string" },
        text,
        trigger: { type: "string" },
        expiresAt: { type: "datetime" },
        cooldownHours: { type: "number" },
        lastShown: { type: "datetime" },
        paused: { type: "boolean", required: true },
        createdAt: datetime,
      },
      indexes: [{ columns: ["owner", "createdAt"] }],
    },
    turns: {
      columns: {
        id: text,
        owner: text,
        session: text,
        project: { type: "string" },
        branchId: text,
        question: text,
        answer: text,
        recordedAt: datetime,
      },
      indexes: [
        { columns: ["owner", "recordedAt"] },
        { columns: ["owner", "branchId"] },
      ],
    },
  },
};

export class ProjectStore {
  private ready?: Promise<void>;
  private readonly pending = new Map<string, Promise<void>>();

  constructor(
    private readonly db: Database,
    private readonly historyLimit: number,
  ) {}

  // Two channels can hit the same reminder at once. Do the check and claim in one owner queue.
  async forOwner<T>(owner: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(owner) ?? Promise.resolve();

    const request = previous.then(async () => {
      this.ready ??= this.db.init(structure).catch((error: unknown) => {
        this.ready = undefined;
        throw error;
      });
      await this.ready;

      return operation();
    });

    const done = request.then(() => undefined, () => undefined);
    this.pending.set(owner, done);

    try {
      return await request;
    } finally {
      if (this.pending.get(owner) === done) this.pending.delete(owner);
    }
  }

  entries(owner: string) {
    return this.db.get<Entry>("entries", {
      where: { owner },
      orderBy: [{ field: "createdAt", direction: "desc" }],
    });
  }

  save(entry: Entry) {
    return this.db.set("entries", entry.id, entry);
  }

  recent(owner: string): Promise<readonly Turn[]> {
    if (!this.historyLimit) return Promise.resolve([]);

    return this.db.get<Turn>("turns", {
      where: { owner },
      orderBy: [{ field: "recordedAt", direction: "desc" }],
      limit: this.historyLimit,
    });
  }

  async append(turn: Turn): Promise<void> {
    await this.db.set("turns", turn.id, turn);

    const expired = await this.db.get<Turn>("turns", {
      where: { owner: turn.owner },
      orderBy: [{ field: "recordedAt", direction: "desc" }],
      offset: this.historyLimit,
    });

    for (const { id } of expired) {
      await this.db.delete("turns", id);
    }
  }

  async forget(owner: string, id: string): Promise<number> {
    const removed = await this.db.delete("entries", { where: { owner, id } });
    if (removed) return removed;

    return this.db.delete("turns", { where: { owner, branchId: id } });
  }
}
