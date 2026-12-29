import { randomUUID } from "node:crypto";
import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  ContextFragment,
  ContextProvider,
  Database,
  EventBus,
  InputMessage,
  MainContext,
  MainContributor,
  MainSummary,
  TurnTrace,
} from "@plaios/core/domain";
import { docs, manifest, type ProjectInput } from "./contract.js";
import { ProjectStore, type Entry } from "./store.js";
import { clip, matchTopics, selectContext, status, words } from "./topics.js";
import { numericLimit, parse, ProjectError, sensitive } from "./validation.js";
import { openBranch, publicEntry, snapshot, type BranchTurns, type Snapshot } from "./view.js";

export type { ProjectInput } from "./contract.js";

export interface ProjectBrainOptions {
  database: Database;
  ownerId?: string;
  events?: EventBus;
  contextBudget?: number | string;
  historyLimit?: number | string;
  now?: () => Date;
}

export interface ProjectDashboard {
  snapshot?: Snapshot;
  actions?: {
    refresh(): Promise<Snapshot>;
    edit(input: ProjectInput): Promise<Snapshot>;
    open(id: string): Promise<BranchTurns>;
  };
}

const maxEntries = 250;

function requireOwner(userId?: string, metadata?: Readonly<Record<string, unknown>>) {
  if (metadata?.guest || typeof userId !== "string" || !userId.trim()) {
    throw new ProjectError("IDENTITY_REQUIRED", "Project Brain needs an identified, non-guest user.");
  }

  return userId;
}

function incoming(message: InputMessage) {
  const { userId, metadata } = message;
  if (typeof userId !== "string" || !userId.trim()) return;

  if (message.guest || metadata?.guest || metadata?.proactive) return;

  const original = metadata?.originalText;
  const text = (typeof original === "string" ? original : message.text).trim();
  if (!text || sensitive(text)) return;

  const session = JSON.stringify([message.channel, message.sessionId]);

  return {
    owner: userId,
    session,
    id: JSON.stringify([userId, session, message.id]),
    text,
  };
}

function publicError(error: unknown): ProjectError {
  if (error instanceof ProjectError) return error;

  return new ProjectError("STORAGE_ERROR", "Project memory is unavailable. Try again.");
}

function notFound(): never {
  throw new ProjectError("NOT_FOUND", "This entry or topic was not found. Check its id with list or show.");
}

export class ProjectBrain implements ContextProvider, Capability<ProjectInput>, MainContributor {
  readonly manifest = manifest;
  private readonly store: ProjectStore;
  private readonly budget: number;
  private readonly historyLimit: number;
  private readonly now: () => Date;
  private readonly offeredReminders = new Set<string>();

  constructor(private readonly options: ProjectBrainOptions) {
    if (!options.database) {
      throw new Error("Project Brain requires a scoped database");
    }

    this.budget = numericLimit(options.contextBudget ?? 2400, 256, 12000, "contextBudget");
    this.historyLimit = numericLimit(options.historyLimit ?? 240, 0, 1000, "historyLimit");
    this.store = new ProjectStore(options.database, this.historyLimit);
    this.now = options.now ?? (() => new Date());
  }

  docs() { return docs; }
  uiComponents() { return []; }

  private async memory(owner: string) {
    const [entries, turns] = await Promise.all([this.store.entries(owner), this.store.recent(owner)]);

    return { entries, turns };
  }

  async contextFor(message: InputMessage): Promise<readonly ContextFragment[]> {
    const input = incoming(message);
    if (!input) return [];

    const { owner, session, text } = input;
    const result = await this.store.forOwner(owner, async () => {
      const { entries, turns } = await this.memory(owner);
      const now = this.now();
      const topics = matchTopics(text, session, entries, turns, now);
      const selection = selectContext(text, topics, entries, now, this.budget);

      for (const entry of selection.shown) {
        await this.store.save({ ...entry, lastShown: now });
      }

      return selection;
    });

    if (result.shown.length) {
      // Avoid replaying an offered reminder as ordinary chat, even if it is later disabled.
      this.offeredReminders.add(input.id);

      if (this.offeredReminders.size > 256) {
        this.offeredReminders.delete(this.offeredReminders.values().next().value!);
      }

      await this.publish(owner, "project.reminder.matched", { count: result.shown.length });
    }

    return result.fragments;
  }

  async recordTurn(message: InputMessage, answer: string, trace?: TurnTrace): Promise<void> {
    const input = incoming(message);
    if (!input || this.offeredReminders.delete(input.id) || !this.historyLimit || sensitive(answer)) return;

    // Management requests often repeat text the user has asked to forget.
    if (trace?.tools.some((tool) => tool.capabilityId === manifest.id)) return;

    const { owner, session, text, id } = input;

    await this.store.forOwner(owner, async () => {
      const { entries, turns } = await this.memory(owner);
      if (turns.some((turn) => turn.id === id)) return;

      const now = this.now();
      const match = matchTopics(text, session, entries, turns, now, true);
      // A comparison belongs to its own topic, outside either individual project.
      const head = match.projects.size > 1 ? undefined : match.related[0]?.branch[0];
      const project = match.projects.size === 1 ? [...match.projects][0] : null;
      const previousTime = turns[0]?.recordedAt.getTime() ?? 0;
      const question = text.replace(/\s+/gu, " ");

      await this.store.append({
        id,
        owner,
        session,
        project: project ?? head?.project ?? null,
        branchId: head?.branchId ?? randomUUID(),
        question: clip(question, 480),
        answer: clip(answer.trim().replace(/\s+/gu, " "), 480),
        recordedAt: new Date(Math.max(now.getTime(), previousTime + 1)),
      });
    });
  }

  async execute(input: ProjectInput, context: CapabilityExecutionContext): Promise<CapabilityResult> {
    try {
      const owner = requireOwner(context.userId, context.metadata);
      const data = await this.request(owner, input, context.signal);

      return { success: true, data };
    } catch (error) {
      const { code, message } = publicError(error);

      return { success: false, error: { code, message, retryable: code === "STORAGE_ERROR" } };
    }
  }

  private async request(owner: string, input: ProjectInput, signal?: AbortSignal) {
    const request = parse(input, this.now());
    const result = await this.store.forOwner(owner, async () => {
      if (signal?.aborted) {
        throw new ProjectError("ABORTED", "Project request was cancelled.");
      }

      return this.apply(owner, request);
    });

    if (!["list", "show", "branch"].includes(request.action)) {
      await this.publish(owner, "project.memory.changed", { action: request.action });
    }

    return result;
  }

  private async apply(owner: string, request: ReturnType<typeof parse>) {
    const { action, id, text, trigger, expiresAt, cooldownHours } = request;

    if (action === "forget") {
      if (!(await this.store.forget(owner, id))) notFound();

      return { id, removed: true };
    }

    if (action === "branch") {
      const turns = openBranch(await this.store.recent(owner), id);
      if (!turns.length) notFound();

      return { id, turns: turns.slice(-20) };
    }

    const entries = await this.store.entries(owner);
    const now = this.now();

    if (action === "pause" || action === "resume") {
      const reminder = entries.find((entry) => entry.id === id && entry.kind === "reminder");
      if (!reminder) notFound();

      if (status(reminder, now) === "expired") {
        throw new ProjectError("EXPIRED", "Create a new reminder to replace this expired one.");
      }

      const saved = await this.store.save({ ...reminder, paused: action === "pause" });

      return publicEntry(saved, now);
    }

    if (action === "list") {
      const view = snapshot(entries, await this.store.recent(owner), now);

      return {
        projects: view.projects,
        branches: view.branches.slice(0, 20),
        reminders: view.entries.filter((entry) => entry.kind === "reminder"),
      };
    }

    const key = words(request.project ?? "").join(" ");
    const project = entries.find((entry) =>
      entry.project && words(entry.project).join(" ") === key,
    )?.project ?? request.project;

    if (action === "show") {
      const rows = entries.filter((entry) => entry.project === project);
      if (!rows.length) notFound();

      return { project, entries: rows.map((row) => publicEntry(row, now)) };
    }

    const kind = action === "remind" ? "reminder" : action;
    const duplicate = entries.find((entry) =>
      entry.kind === kind && entry.project === project && entry.text === text &&
      entry.trigger === trigger && status(entry, now) !== "expired",
    );

    if (duplicate) return publicEntry(duplicate, now);

    if (entries.length >= maxEntries) {
      throw new ProjectError("ENTRY_LIMIT", "Remove an old entry before saving another one.");
    }

    const record: Entry = {
      id: randomUUID(),
      owner,
      kind,
      project,
      text,
      trigger,
      expiresAt,
      cooldownHours,
      lastShown: null,
      paused: false,
      createdAt: now,
    };
    await this.store.save(record);

    return publicEntry(record, now);
  }

  private async publish(userId: string, type: string, data: Record<string, unknown>) {
    try {
      await this.options.events?.publish({ type, userId, data });
    } catch {
      console.warn("[project-brain] Memory saved but event delivery failed.");
    }
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const title = "Project Brain";
    signal?.throwIfAborted();

    if (!userId?.trim() || (this.options.ownerId && userId !== this.options.ownerId)) {
      return { title, status: "idle", items: [] };
    }

    const entries = await this.store.forOwner(userId, () => this.store.entries(userId));
    signal?.throwIfAborted();

    const it = locale === "it";
    const { projects, entries: notes } = snapshot(entries, [], this.now());
    const active = notes.filter((note) =>
      note.kind === "reminder" && ["active", "cooldown"].includes(note.status),
    );
    const decisions = notes.filter((note) => note.kind === "decision").length;

    return {
      title,
      ...(it && {
        icon: "notebook",
        description: notes.length
          ? "Ritrova decisioni e promemoria per progetto."
          : "Salva la prima decisione di un progetto.",
      }),
      status: notes.length ? "ok" : "idle",
      metrics: [
        { label: it ? "Progetti" : "Projects", value: projects.length },
        { label: it ? "Decisioni" : "Decisions", value: decisions },
        { label: it ? "Promemoria attivi" : "Active reminders", value: active.length },
      ],
      items: projects.slice(0, 4).map(({ name, facts, decisions }) => ({
        id: name,
        title: name,
        detail: it
          ? `${facts} ${facts === 1 ? "fatto" : "fatti"}`
            + ` · ${decisions} ${decisions === 1 ? "decisione" : "decisioni"}`
          : facts + " facts · " + decisions + " decisions",
      })),
    };
  }

  async microfrontendData(): Promise<ProjectDashboard> {
    const owner = this.options.ownerId;
    if (!owner?.trim()) return {};

    const refresh = () => this.store.forOwner(owner, async () => {
      const { entries, turns } = await this.memory(owner);

      return snapshot(entries, turns, this.now());
    });

    return {
      snapshot: await refresh(),
      actions: {
        refresh,
        edit: async (input) => {
          try {
            await this.request(owner, input);
          } catch (error) {
            throw publicError(error);
          }

          return refresh();
        },
        open: (id) => this.store.forOwner(owner, async () =>
          openBranch(await this.store.recent(owner), id),
        ),
      },
    };
  }
}
