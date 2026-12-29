import type { Database, DatabaseRecord } from "@plaios/core/domain";
import type { Checkpoint, MissionStatus, MissionView } from "./contracts.js";

export interface SavedStep extends Checkpoint {
  inputJson: string;
  version?: string;
  retrySafe: boolean;
}

export interface Mission extends Omit<MissionView, "steps"> {
  userId: string;
  steps: SavedStep[];
  origin: string;
}

interface Row extends DatabaseRecord {
  id: string;
  userId: string;
  origin: string;
  active: boolean;
  updatedAt: string;
  record: Mission;
}

const TABLE = "missions";
const terminal = new Set<MissionStatus>(["verified", "failed", "uncertain", "expired", "cancelled"]);

export function finished(mission: Pick<Mission, "status">): boolean {
  return terminal.has(mission.status);
}

export function view({ userId, origin, steps, ...fields }: Mission): MissionView {
  return {
    ...fields,
    steps: steps.map(({ inputJson, version, retrySafe, ...checkpoint }) => checkpoint),
  };
}

export class MissionStore {
  private ready?: Promise<void>;
  private tail = Promise.resolve();

  constructor(private readonly database: Database) {}

  // One live input owns this namespace. Never hold this queue over a delegated call.
  serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(async () => {
      this.ready ??= this.init().catch((error: unknown) => {
        this.ready = undefined;
        throw error;
      });
      await this.ready;

      return work();
    });
    this.tail = next.then(() => undefined, () => undefined);

    return next;
  }

  private init(): Promise<void> {
    return this.database.init({
      tables: {
        [TABLE]: {
          primaryKey: "id",
          columns: {
            id: { type: "string", required: true },
            userId: { type: "string", required: true },
            origin: { type: "string", required: true },
            active: { type: "boolean", required: true },
            updatedAt: { type: "string", required: true },
            record: { type: "json", required: true },
          },
          indexes: [
            { columns: ["active"] },
            { columns: ["userId", "origin"] },
            { columns: ["userId", "updatedAt"] },
          ],
        },
      },
    });
  }

  async save(mission: Mission): Promise<void> {
    mission.updatedAt = new Date().toISOString();
    await this.database.set<Row>(TABLE, mission.id, {
      id: mission.id,
      userId: mission.userId,
      origin: mission.origin,
      active: !finished(mission),
      updatedAt: mission.updatedAt,
      record: mission,
    });
  }

  async get(id: string, userId: string): Promise<Mission | undefined> {
    const row = await this.database.get<Row>(TABLE, id);

    return row?.userId === userId ? row.record : undefined;
  }

  async fromCall(userId: string, origin: string): Promise<Mission | undefined> {
    const [row] = await this.database.get<Row>(TABLE, {
      where: { userId, origin },
      limit: 1,
    });

    return row?.record;
  }

  async active(userId?: string): Promise<Mission[]> {
    const rows = await this.database.get<Row>(TABLE, {
      where: userId ? { active: true, userId } : { active: true },
      orderBy: [{ field: "updatedAt" }],
    });

    return rows.map(({ record }) => record);
  }

  async recent(userId: string): Promise<MissionView[]> {
    const live = await this.active(userId);
    const rows = await this.database.get<Row>(TABLE, {
      where: { userId, active: false },
      orderBy: [{ field: "updatedAt", direction: "desc" }],
      limit: 50 - live.length,
    });

    return [...live.reverse().map(view), ...rows.map(({ record }) => view(record))];
  }
}
