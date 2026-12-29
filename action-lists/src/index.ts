import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  Database,
  DatabaseRecord,
  DatabaseStructure,
  MainContext,
  MainContributor,
  MainSummary,
} from "@plaios/core/domain";
import {
  actions, docs, inputFields, manifest, maxBatch, maxItemLength, maxNameLength,
  type ListsInput,
} from "./manifest.js";

export type { ListsInput } from "./manifest.js";

export interface ListsOptions {
  database: Database;
  ownerId?: string;
  maxLists?: number | string;
  maxItemsPerList?: number | string;
}

interface Item {
  text: string;
  completed: boolean;
}

interface ListRow extends DatabaseRecord {
  id: string;
  owner: string;
  name: string;
  items: Item[];
}

interface ListSummary {
  listName: string;
  openCount: number;
  completedCount: number;
}

interface ListView {
  listName: string;
  open: string[];
  completed: string[];
}

export interface ListsDashboard {
  ownerConfigured: boolean;
  lists: ListView[];
}

export type ListsOutput =
  | { lists: ListSummary[] }
  | ListView
  | (ListSummary & { changed: string[] });

type Result = CapabilityResult<ListsOutput>;
const TABLE = "lists";
const structure: DatabaseStructure = {
  tables: {
    [TABLE]: {
      primaryKey: "id",
      columns: {
        id: { type: "string", required: true },
        owner: { type: "string", required: true },
        name: { type: "string", required: true },
        items: { type: "json", required: true },
      },
      indexes: [{ columns: ["owner", "name"] }],
    },
  },
};

export class ListsCapability implements Capability<ListsInput, ListsOutput>, MainContributor {
  readonly manifest = manifest;
  private readonly database: Database;
  private readonly webOwner?: string;
  private readonly maxLists: number;
  private readonly maxItems: number;
  private ready?: Promise<void>;
  private readonly pending = new Map<string, Promise<void>>();

  constructor(options: ListsOptions) {
    if (!options.database) throw new Error("Personal lists require a database");
    this.database = options.database;
    this.webOwner = userOwner(options.ownerId);
    this.maxLists = limit(options.maxLists ?? 30, 100, "maxLists");
    this.maxItems = limit(options.maxItemsPerList ?? 100, 200, "maxItemsPerList");
  }

  uiComponents() { return []; }
  docs() { return docs; }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const it = locale === "it";
    const heading = { title: it ? "Liste personali" : "Personal lists", icon: "list-checks" };

    if (!this.webOwner || userOwner(userId) !== this.webOwner || signal?.aborted) {
      return { ...heading, status: "idle" };
    }

    const lists = await this.rows(this.webOwner);
    let open = 0;
    let completed = 0;

    for (const list of lists) {
      const { openCount, completedCount } = summary(list);
      open += openCount;
      completed += completedCount;
    }

    return {
      ...heading,
      status: lists.length ? "ok" : "idle",
      description: it
        ? "Consulta i progressi e aggiorna le voci in chat."
        : "Review your progress and update items in chat.",
      metrics: [
        { label: it ? "Liste" : "Lists", value: lists.length },
        { label: it ? "Da fare" : "Open", value: open },
        { label: it ? "Completate" : "Completed", value: completed },
      ],
    };
  }

  async microfrontendData(): Promise<ListsDashboard> {
    if (!this.webOwner) return { ownerConfigured: false, lists: [] };

    const lists = await this.rows(this.webOwner);
    return { ownerConfigured: true, lists: lists.map(view) };
  }

  private ensureDatabase(): Promise<void> {
    return this.ready ??= this.database.init(structure).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
  }

  private async rows(owner: string): Promise<ListRow[]> {
    await this.ensureDatabase();
    const rows = await this.database.get<ListRow>(TABLE, { where: { owner }, orderBy: [{ field: "name" }] });
    return rows.filter((row) => row.owner === owner);
  }

  async execute(input: ListsInput, context: CapabilityExecutionContext): Promise<Result> {
    if (context.metadata?.guest) return failure("GUEST_DENIED", "Guest access to personal lists is disabled.");
    const owner = ownerOf(context);
    if (!owner) return failure("IDENTITY_REQUIRED", "Personal lists need an identified user or a web chat session.");
    if (!input || !actions.includes(input.action) ||
      Object.keys(input).some((key) => !inputFields.includes(key)) ||
      inputFields.some((key) => !Object.hasOwn(input, key))) {
      return failure("VALIDATION_ERROR", "Use only action, listName and items.");
    }

    // Two quick messages or parallel tool calls can edit the same list. Keep the
    // read, validation and single-row write together for each owner.
    const previous = this.pending.get(owner) ?? Promise.resolve();
    const request = previous
      .then(async () => {
        if (context.signal?.aborted) return cancelled();
        return this.apply(input, owner, context.signal);
      })
      .catch((): Result => ({
        success: false,
        error: { code: "LISTS_STORAGE_ERROR", message: "Could not access the lists database.", retryable: true },
      }));
    const done = request.then(() => undefined);
    this.pending.set(owner, done);
    try {
      return await request;
    } finally {
      if (this.pending.get(owner) === done) this.pending.delete(owner);
    }
  }

  private async apply({ action, listName, items }: ListsInput, owner: string, signal?: AbortSignal): Promise<Result> {
    if (action === "list") {
      if (listName !== null || items !== null) return failure("VALIDATION_ERROR", "Use null for listName and items when listing all lists.");
      const lists = await this.rows(owner);
      return { success: true, data: { lists: lists.map(summary) } };
    }

    const name = label(listName, maxNameLength);
    if (!name) return failure("VALIDATION_ERROR", `List names must be 1–${maxNameLength} characters long.`);
    const id = JSON.stringify([owner, name.toLowerCase()]);
    await this.ensureDatabase();
    const row = await this.database.get<ListRow>(TABLE, id);
    if (row && row.owner !== owner) return failure("LIST_NOT_FOUND", "List not found.");
    if (!row && action !== "add") return failure("LIST_NOT_FOUND", "List not found. Use list to check available names.");
    const list = row ?? { id, owner, name, items: [] };
    if (action === "show") {
      if (items !== null) return failure("VALIDATION_ERROR", "Use null for items when showing a list.");
      return { success: true, data: view(list) };
    }

    if (!Array.isArray(items) || !items.length || items.length > maxBatch) {
      return failure("VALIDATION_ERROR", `Pass 1–${maxBatch} items per edit.`);
    }
    const requested = new Map<string, string>();
    for (const raw of items) {
      const text = label(raw, maxItemLength);
      if (!text) return failure("VALIDATION_ERROR", `Each item must be 1–${maxItemLength} characters long.`);
      const key = text.toLowerCase();
      if (!requested.has(key)) requested.set(key, text);
    }

    const entries = new Map(list.items.map((item) => [item.text.toLowerCase(), item]));
    const changed: string[] = [];
    for (const [key, text] of requested) {
      const current = entries.get(key);
      if (!current && action !== "add") {
        return failure("ITEM_NOT_FOUND", "No changes made. Use show to check the exact item labels.");
      }
      if (action === "remove") {
        entries.delete(key);
      } else {
        const completed = action === "complete";
        if (current?.completed === completed) continue;
        entries.set(key, { text: current?.text ?? text, completed });
      }
      changed.push(current?.text ?? text);
    }

    if (entries.size > list.items.length && entries.size > this.maxItems) {
      return failure("ITEM_LIMIT", `Each list can hold up to ${this.maxItems} items, including completed ones.`);
    }
    if (!row) {
      const owned = await this.database.get<ListRow>(TABLE, { where: { owner }, limit: this.maxLists });
      if (owned.length >= this.maxLists) return failure("LIST_LIMIT", `Each user can keep up to ${this.maxLists} lists.`);
    }
    if (signal?.aborted) return cancelled();
    const updated = { ...list, items: Array.from(entries.values()) };
    if (!updated.items.length) await this.database.delete(TABLE, id);
    else if (changed.length) await this.database.set(TABLE, id, updated);
    return { success: true, data: { ...summary(updated), changed } };
  }
}

function userOwner(id: unknown): string | undefined {
  if (typeof id !== "string" || !id || id.trim() !== id || id.length > 256 ||
    /\p{Cc}|\p{Cf}/u.test(id) || /^(?:(?:guest|anon|anonymous|unknown)$|plaios-session:)/i.test(id)) {
    return undefined;
  }

  return `user:${id}`;
}

function ownerOf({ userId, sessionId, metadata }: CapabilityExecutionContext): string | undefined {
  const owner = !metadata?.anonymous && userOwner(userId);
  if (owner) return owner;
  // Telegram sessions can include several senders. Never treat a chat ID as a user.
  if (metadata?.channel === "web" && typeof sessionId === "string" && sessionId.trim()) return `web:${sessionId}`;
  return undefined;
}

function label(value: unknown, maximum: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  return text && !text.includes("\0") && Array.from(text).length <= maximum ? text : undefined;
}

function limit(value: number | string, maximum: number, field: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > maximum) {
    throw new Error(`${field} must be an integer between 1 and ${maximum}`);
  }
  return number;
}

function summary({ name, items }: ListRow): ListSummary {
  const completedCount = items.filter((item) => item.completed).length;
  return { listName: name, openCount: items.length - completedCount, completedCount };
}

function view({ name, items }: ListRow): ListView {
  const open: string[] = [];
  const completed: string[] = [];

  for (const item of items) (item.completed ? completed : open).push(item.text);

  return { listName: name, open, completed };
}

function failure(code: string, message: string): Result {
  return { success: false, error: { code, message, retryable: false } };
}

function cancelled(): Result {
  return failure("ABORTED", "List request cancelled.");
}
