import { createHash } from "node:crypto";
import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  Database,
  DatabaseRecord,
  DatabaseStructure,
  InputInterface,
  MainContext,
  MainContributor,
  MainSummary,
  Memory,
  System2,
} from "@plaios/core/domain";
import { changedChats, type ChatUpdate, type Machine, type ReadChat } from "./chats.js";
import { T3McpClient, T3ToolError } from "./client.js";
import {
  DEFAULT_DAYS,
  docs,
  manifest,
  MAX_DAYS,
  type DiaryInput,
  type DiaryMachine,
  type DiaryNote,
  type DiaryOutput,
} from "./diary-contract.js";
import { memoryText, writeNote, type WorkNote } from "./notes.js";

export type { DiaryInput, DiaryMachine, DiaryNote, DiaryOutput } from "./diary-contract.js";

export interface T3WorkDiaryOptions {
  database: Database;
  memory: Memory;
  system2: System2;
  ownerId?: string;
  url?: string;
  token?: string;
  /** What to call the computer behind `url`. */
  name?: string;
  /** JSON array of other computers: name, url and token. */
  otherMachines?: string;
  intervalMinutes?: number;
  timezone?: string;
  machines?: readonly Machine[];
  now?: () => Date;
}

export interface DiarySnapshot {
  configured: boolean;
  today: string;
  updating: boolean;
  problem: boolean;
  notes: DiaryNote[];
  machines: DiaryMachine[];
}

export interface DiaryDashboard extends DiarySnapshot {
  actions?: {
    refresh(): Promise<DiarySnapshot>;
    update(): Promise<DiarySnapshot>;
  };
}

type SeenChat = ReadChat & DatabaseRecord & { id: string; machine: string };
type SavedMachine = DiaryMachine & DatabaseRecord;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** The first reading looks this far back, so the diary starts with the work in progress. */
const LOOK_BACK = 7 * DAY;
const PAGE_DAYS = 14;
const PROJECT_NOTES = 10;
const MAX_NOTES = 60;
const MEMORY_NAMESPACE = "work-diary";

const structure: DatabaseStructure = {
  tables: {
    chats: {
      columns: {
        id: { type: "string", required: true },
        machine: { type: "string", required: true },
        updatedAt: { type: "string", required: true },
        readAt: { type: "string", required: true },
      },
      indexes: [{ columns: ["machine", "updatedAt"] }],
    },
    notes: {
      columns: {
        id: { type: "string", required: true },
        key: { type: "string", required: true },
        project: { type: "string", required: true },
        day: { type: "string", required: true },
        machines: { type: "json", required: true },
        chats: { type: "json", required: true },
        status: { type: "string", required: true },
        next: { type: "string" },
        updatedAt: { type: "string", required: true },
      },
      indexes: [{ columns: ["key", "day"] }, { columns: ["day"] }],
    },
    machines: {
      primaryKey: "name",
      columns: {
        name: { type: "string", required: true },
        readAt: { type: "string" },
        problem: { type: "string" },
      },
    },
  },
};

/** Reads the owner's T3 Code chats and keeps one note per project and day, in its own store and in memory. */
export class T3WorkDiary implements InputInterface, Capability<DiaryInput, DiaryOutput>, MainContributor {
  readonly channel = "work-diary";
  readonly manifest = manifest;
  private readonly database: Database;
  private readonly memory: Memory;
  private readonly model: System2;
  private readonly ownerId: string;
  private readonly machines: readonly Machine[];
  private readonly interval: number;
  private readonly calendar: Intl.DateTimeFormat;
  private readonly now: () => Date;
  private ready?: Promise<void>;
  private pending?: Promise<void>;
  private lifetime = new AbortController();
  private timer?: NodeJS.Timeout;
  private failed = false;

  constructor(options: T3WorkDiaryOptions) {
    const owner = options.ownerId?.trim() ?? "";

    this.database = options.database;
    this.memory = options.memory;
    this.model = options.system2;
    this.ownerId = /^(?:guest|anon|anonymous|unknown)$/i.test(owner) ? "" : owner;
    this.machines = options.machines ?? configuredMachines(options);
    this.interval = minutes(options.intervalMinutes ?? 60) * MINUTE;
    this.calendar = new Intl.DateTimeFormat("en-CA", {
      timeZone: options.timezone?.trim() || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    this.now = options.now ?? (() => new Date());
  }

  docs() { return docs; }
  uiComponents() { return []; }

  async start(): Promise<void> {
    if (this.timer) throw new Error("The work diary is already running.");

    const { signal } = this.lifetime;

    if (this.ownerId) {
      this.timer = setInterval(() => void this.update(), this.interval);
      this.timer.unref?.();
      void this.update();
    }

    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    this.lifetime.abort();
    await this.pending;
    this.lifetime = new AbortController();
  }

  close() { return this.stop(); }

  /** Reads what is new on every computer. Callers during a reading share it. */
  update(): Promise<void> {
    this.pending ??= this.readAll(this.lifetime.signal)
      .then(() => { this.failed = false; })
      .catch((error: unknown) => {
        if (this.lifetime.signal.aborted) return;

        this.failed = true;
        // The message could quote a chat. The kind of error is enough to look into it.
        console.warn(`[t3-diary] Update stopped, trying again later: ${error instanceof Error ? error.name : "error"}`);
      })
      .finally(() => { this.pending = undefined; });

    return this.pending;
  }

  private async readAll(signal: AbortSignal): Promise<void> {
    await this.open();

    const since = new Date(this.now().getTime() - LOOK_BACK);
    const updates = (await Promise.all(this.machines.map((machine) => this.readMachine(machine, since, signal)))).flat();
    const projects = Map.groupBy(updates.filter(({ lines }) => lines.length), ({ project }) => keyOf(project));

    await this.markRead(updates.filter(({ lines }) => !lines.length));

    // One at a time: a model that is down fails once, and the chats left unread wait for the next hour.
    for (const [key, chats] of projects) {
      signal.throwIfAborted();
      await this.writeProject(key, chats, signal);
      await this.markRead(chats);
    }
  }

  private async readMachine(machine: Machine, since: Date, signal: AbortSignal): Promise<ChatUpdate[]> {
    const { name } = machine;
    const readAt = this.now().toISOString();
    const seen = new Map((await this.database.get<SeenChat>("chats", {
      where: { machine: name },
      orderBy: [{ field: "updatedAt", direction: "desc" }],
      limit: 1_000,
    })).map((chat) => [chat.id, chat]));

    let updates: ChatUpdate[];

    try {
      updates = await changedChats(machine, (id) => seen.get(id), since, signal);
    } catch (error) {
      signal.throwIfAborted();

      // A laptop that is asleep is normal. Its chats wait for it to wake up.
      const last = await this.database.get<SavedMachine>("machines", name);
      const problem = error instanceof T3ToolError || /\b40[13]\b|unauthori[sz]ed/i.test(String(error)) ? "refused" : "unreachable";
      await this.database.set<SavedMachine>("machines", name, { name, readAt: last?.readAt ?? null, problem });

      return [];
    }

    await this.database.set<SavedMachine>("machines", name, { name, readAt, problem: null });

    return updates;
  }

  private async writeProject(key: string, chats: readonly ChatUpdate[], signal: AbortSignal): Promise<void> {
    const latest = chats.reduce((left, right) => Date.parse(right.readAt) > Date.parse(left.readAt) ? right : left);
    const day = this.dayOf(new Date(latest.readAt));
    const [previous] = await this.database.get<WorkNote>("notes", {
      where: { key },
      orderBy: [{ field: "day", direction: "desc" }],
      limit: 1,
    });
    const project = previous?.project ?? latest.project;
    const written = await writeNote(this.model, project, previous, chats, signal);
    const sameDay = previous?.day === day ? previous : undefined;
    const note: WorkNote = {
      id: `${day}:${key}`,
      key,
      project,
      day,
      machines: union(sameDay?.machines, chats.map(({ machine }) => machine)),
      chats: union(sameDay?.chats, chats.map(({ title }) => title)),
      ...written,
      updatedAt: latest.readAt,
    };

    await this.memory.remember({
      id: `${MEMORY_NAMESPACE}-${createHash("sha256").update(`${this.ownerId}\n${note.id}`).digest("hex").slice(0, 32)}`,
      kind: "episodic",
      content: memoryText(note),
      createdAt: this.now(),
      factDate: new Date(latest.readAt),
      userId: this.ownerId,
      metadata: { namespace: MEMORY_NAMESPACE, source: "t3code", project, day },
    });
    await this.database.set("notes", note.id, note);
  }

  private async markRead(chats: readonly ChatUpdate[]): Promise<void> {
    for (const { id, machine, updatedAt, readAt } of chats) {
      await this.database.set<SeenChat>("chats", id, { id, machine, updatedAt, readAt });
    }
  }

  async execute(input: DiaryInput, context: CapabilityExecutionContext): Promise<CapabilityResult<DiaryOutput>> {
    const { userId, metadata, signal } = context;

    if (!this.ownerId || userId !== this.ownerId || metadata?.guest || metadata?.anonymous) {
      return failure("OWNER_REQUIRED", "Only the owner can read the work diary.");
    }

    const { project = null, days = null } = input ?? {};

    if ((project !== null && typeof project !== "string") ||
        (days !== null && (!Number.isInteger(days) || days < 1 || days > MAX_DAYS))) {
      return failure("VALIDATION_ERROR", `Give a project name or null, and 1–${MAX_DAYS} days or null.`);
    }

    if (signal?.aborted) return failure("ABORTED", "Reading cancelled.");

    try {
      return { success: true, data: await this.read(project?.trim() || null, days) };
    } catch {
      return failure("STORAGE_ERROR", "The work diary is unavailable. Try again.", true);
    }
  }

  private async read(project: string | null, days: number | null): Promise<DiaryOutput> {
    await this.open();

    const today = this.dayOf(this.now());
    const span = days ?? (project ? null : DEFAULT_DAYS);
    const oldest = span ? this.dayOf(new Date(this.now().getTime() - (span - 1) * DAY)) : "";
    const key = project && keyOf(project);
    const rows = await this.database.get<WorkNote>("notes", {
      orderBy: [{ field: "day", direction: "desc" }, { field: "updatedAt", direction: "desc" }],
      limit: 1_000,
    });
    const notes = rows
      .filter((note) => note.day >= oldest && (!key || note.key.includes(key)))
      .slice(0, project ? PROJECT_NOTES : MAX_NOTES)
      .map(publicNote);

    return { today, notes, machines: await this.machineStates() };
  }

  private async machineStates(): Promise<DiaryMachine[]> {
    const saved = await this.database.get<SavedMachine>("machines");

    return this.machines.map(({ name }) => {
      const state = saved.find((machine) => machine.name === name);

      return { name, readAt: state?.readAt ?? null, problem: state?.problem ?? null };
    });
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const it = locale === "it";
    const title = it ? "Diario di lavoro" : "Work diary";

    if (!this.ownerId || userId !== this.ownerId) return { title, status: "idle" };

    signal?.throwIfAborted();
    const { notes } = await this.read(null, 1);

    return {
      title,
      icon: "notebook",
      description: notes.length
        ? (it ? "I progetti a cui hai lavorato oggi." : "The projects you worked on today.")
        : (it ? "Oggi non hai ancora lavorato in T3 Code." : "No work in T3 Code yet today."),
      status: notes.length ? "ok" : "idle",
      items: notes.slice(0, 8).map(({ project, day, status, next }) => ({
        id: `${day}:${keyOf(project)}`,
        title: project,
        detail: next ?? status,
      })),
    };
  }

  async microfrontendData(): Promise<DiaryDashboard> {
    if (!this.ownerId) {
      return { configured: false, today: this.dayOf(this.now()), updating: false, problem: false, notes: [], machines: [] };
    }

    return {
      ...await this.snapshot(),
      actions: {
        refresh: () => this.snapshot(),
        // The first reading takes minutes, longer than a page should wait. It asks again with refresh.
        update: () => {
          void this.update();

          return this.snapshot();
        },
      },
    };
  }

  private async snapshot(): Promise<DiarySnapshot> {
    return { configured: true, updating: this.pending !== undefined, problem: this.failed, ...await this.read(null, PAGE_DAYS) };
  }

  private async open(): Promise<void> {
    this.ready ??= this.database.init(structure).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });

    await this.ready;
  }

  /** The owner's calendar day, as YYYY-MM-DD. */
  private dayOf(date: Date): string {
    return this.calendar.format(date);
  }
}

function configuredMachines({ url, token, name, otherMachines }: T3WorkDiaryOptions): Machine[] {
  const first = url?.trim() && token?.trim() ? [{ name: name?.trim() || "Mac", url, token }] : [];
  const all = [...first, ...parseMachines(otherMachines)];

  if (!all.length) throw new Error("Set T3_MCP_URL and T3_MCP_TOKEN, or T3_OTHER_MACHINES, for the work diary.");

  if (new Set(all.map((machine) => machine.name)).size !== all.length) {
    throw new Error("Every computer in the work diary needs its own name.");
  }

  return all.map((machine) => ({ name: machine.name, client: new T3McpClient(machine.url, machine.token) }));
}

function parseMachines(value?: string): { name: string; url: string; token: string }[] {
  if (!value?.trim()) return [];

  let entries: unknown;

  try {
    entries = JSON.parse(value);
  } catch {
    // The original error would quote the tokens.
    throw new Error("T3_OTHER_MACHINES must be a JSON array.");
  }

  const filled = (field: unknown) => typeof field === "string" && field.trim() !== "";

  if (!Array.isArray(entries) || !entries.every((entry) => filled(entry?.name) && filled(entry?.token) && URL.canParse(entry?.url))) {
    throw new Error("Each computer in T3_OTHER_MACHINES needs a name, a url and a token.");
  }

  return entries.map((entry) => ({ name: entry.name.trim(), url: entry.url, token: entry.token.trim() }));
}

function minutes(value: number): number {
  if (!Number.isInteger(value) || value < 15 || value > 1_440) {
    throw new Error("intervalMinutes must be an integer from 15 to 1440.");
  }

  return value;
}

/** The same project can be written differently on two computers, such as go2Project and go2project. */
function keyOf(project: string): string {
  return project.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function union(before: readonly string[] = [], after: readonly string[]): string[] {
  return [...new Set([...before, ...after])];
}

function publicNote({ project, day, machines, chats, status, next }: WorkNote): DiaryNote {
  return { project, day, machines, chats, status, next };
}

function failure(code: string, message: string, retryable = false): CapabilityResult<never> {
  return { success: false, error: { code, message, retryable } };
}
