import { createHash } from "node:crypto";
import type { Database, DatabaseStructure } from "@plaios/core/domain";
import type { BriefingSnapshot } from "./contracts.js";

const structure: DatabaseStructure = {
  tables: {
    briefing: {
      columns: {
        id: { type: "string", required: true },
        snapshot: { type: "json", required: true },
      },
    },
    deliveries: {
      columns: {
        id: { type: "string", required: true },
        owner: { type: "string", required: true },
        date: { type: "string", required: true },
      },
      indexes: [{ columns: ["owner", "date"] }],
    },
  },
};

export class BriefingStore {
  private readonly owner: string;
  private ready?: Promise<void>;
  private pending = Promise.resolve();

  constructor(private readonly database: Database, userId: string) {
    this.owner = createHash("sha256").update(userId).digest("hex");
  }

  async read(): Promise<BriefingSnapshot> {
    try {
      await (this.ready ??= this.database.init(structure));
      const row = await this.database.get<{ snapshot: BriefingSnapshot }>("briefing", this.owner);

      return row?.snapshot ?? {
        settings: {
          enabled: false,
          time: "08:00",
          timezone: "UTC",
          preferredOutputChannel: null,
          sources: null,
        },
      };
    } catch {
      this.ready = undefined;
      throw new Error("Could not read the private briefing.");
    }
  }

  update(change: (state: BriefingSnapshot) => BriefingSnapshot | Promise<BriefingSnapshot>) {
    const operation = this.pending.then(async () => {
      const current = await this.read();
      const snapshot = await change(current);

      if (snapshot !== current) {
        await this.database.set("briefing", this.owner, { snapshot });
      }

      return snapshot;
    });

    // Keep later edits independent of errors surfaced to the initiating caller.
    this.pending = operation.then(() => undefined, () => undefined);

    return operation.catch(() => {
      throw new Error("Could not update the private briefing.");
    });
  }

  async reserve(date: string) {
    const owner = this.owner;
    const id = owner + ":" + date;

    // A unique insert before handing off to the listener also covers overlapping runtime restarts.
    try {
      await this.database.add("deliveries", { id, owner, date });
    } catch {
      if (await this.database.get("deliveries", id)) return false;

      throw new Error("Could not reserve the daily notification.");
    }

    const old = await this.database.get<{ id: string }>("deliveries", {
      where: { owner },
      orderBy: [{ field: "date", direction: "desc" }],
      offset: 7,
    });

    for (const row of old) await this.database.delete("deliveries", row.id);

    return true;
  }
}
