import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  DatabaseRecord,
  DatabaseStructure,
  EventInput,
  InputInterface,
  InputListener,
  MainContext,
  MainContributor,
  MainSummary,
} from "@plaios/core/domain";
import { analyze, resolveFinding, type Reference } from "./analysis.js";
import {
  confirmedFact,
  manifest,
  type Finding,
  type NightReflectionOptions,
  type ReflectionData,
  type ReflectionInput,
  type ReflectionStatus,
} from "./contracts.js";

export type {
  Evidence,
  Finding,
  FindingKind,
  NightReflectionOptions,
  ReflectionData,
  ReflectionInput,
  ReflectionStatus,
} from "./contracts.js";

const MAX_DECISIONS = 128;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const ERROR = "Memory review failed. Check the memory and database connections, then retry.";

interface State {
  schedule: ReflectionStatus["schedule"];
  lastRun: ReflectionStatus["lastRun"];
  lastError?: string;
  findings: Reference[];
  reviewed: ReflectionData["reviewed"];
}

interface Row extends DatabaseRecord {
  id: string;
  state: State;
}

const structure: DatabaseStructure = {
  tables: {
    reviews: {
      columns: {
        id: { type: "string", required: true },
        state: { type: "json", required: true },
      },
    },
  },
};

function empty(): State {
  return {
    schedule: { enabled: false, time: "03:00" },
    lastRun: null,
    findings: [],
    reviewed: [],
  };
}

function status(state: State): ReflectionStatus {
  const counts = { duplicate: 0, contradiction: 0, consolidation: 0, procedure: 0 };
  for (const finding of state.findings) counts[finding.kind]++;

  return {
    schedule: state.schedule,
    lastRun: state.lastRun,
    lastError: state.lastError,
    counts,
    pending: state.findings.length,
  };
}

function validUser(user?: string): user is string {
  return typeof user === "string" && user.length > 0 && user.length <= 256
    && user === user.trim() && !/[\p{Cc}\p{Cf}]/u.test(user);
}

function failure(code: string, message: string, retryable = false): CapabilityResult<never> {
  return { success: false, error: { code, message, retryable } };
}

class ReviewError extends Error {}

export class NightReflectionAdapter
  implements InputInterface, Capability<ReflectionInput, ReflectionStatus>, MainContributor {
  readonly channel = "night-reflection";
  readonly manifest = manifest;
  private readonly owner?: string;
  private readonly pending = new Map<string, Promise<void>>();
  private ready?: Promise<void>;
  private stopped?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private scheduled?: Promise<void>;

  constructor(private readonly options: NightReflectionOptions) {
    if (!options.database || !options.memory) {
      throw new Error("Night Reflection requires both database and memory.");
    }

    this.owner = validUser(options.ownerId) ? options.ownerId : undefined;
  }

  uiComponents() { return []; }

  docs() {
    return `# manage_reflection
Use {"action":"run"} when the user requests a fresh review of their memories.
Use {"action":"status"} for the last review time, schedule and pending counts.
The review identifies possible duplicates, conflicts, related facts and repeated procedures.
Only the owner can inspect evidence, save a note, dismiss a finding or schedule daily reviews
in Night Reflection. Never claim that a review changed memory or ran a procedure.`;
  }

  // This input is a local clock. A memory must never become an agent prompt.
  async start(_listener: InputListener): Promise<void> {
    if (this.stopped) throw new Error("Night Reflection is already listening.");

    const stopped = new Promise<void>((resolve) => { this.stopped = resolve; });
    const instance = this.stopped;

    try {
      if (this.owner) {
        const state = await this.load(this.owner);
        if (instance === this.stopped) this.schedule(state.schedule);
      }

      await stopped;
    } catch (error) {
      if (instance === this.stopped) await this.stop();

      throw error;
    }
  }

  async stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stopped?.();
    this.stopped = undefined;
    await this.scheduled;
    await Promise.all(this.pending.values());
  }

  close() { return this.stop(); }

  async execute(input: ReflectionInput, context: CapabilityExecutionContext): Promise<CapabilityResult<ReflectionStatus>> {
    if (context.metadata?.guest) return failure("GUEST_DENIED", "Guest access is disabled.");

    const user = context.userId;
    if (!validUser(user)) return failure("IDENTITY_REQUIRED", "An identified user is required.");

    if (!input || Object.keys(input).length !== 1 || !Object.hasOwn(input, "action") ||
        (input.action !== "run" && input.action !== "status")) {
      return failure("VALIDATION_ERROR", "Choose run or status.");
    }

    try {
      context.signal?.throwIfAborted();
      const data = input.action === "run"
        ? await this.run(user, "manual", context.signal)
        : status(await this.load(user));

      return { success: true, data };
    } catch {
      if (context.signal?.aborted) return failure("ABORTED", "Reflection cancelled.");

      return failure("REFLECTION_FAILED", ERROR, true);
    }
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    signal?.throwIfAborted();
    const title = "Night Reflection";

    if (!validUser(userId) || (this.owner && this.owner !== userId)) {
      return { title, status: "idle", metrics: [], items: [] };
    }

    const { pending, counts, lastRun, lastError, schedule } = status(await this.load(userId));
    const it = locale === "it";
    const kinds: Record<string, string> = {
      duplicate: "Possibili duplicati",
      contradiction: "Informazioni in conflitto",
      consolidation: "Informazioni da unire",
      procedure: "Procedure ricorrenti",
    };
    const manual = lastRun ? "Revisione manuale della memoria." : "Avvia la prima revisione della memoria.";
    let description = it ? manual : "Manual review";

    if (schedule.enabled) {
      description = (it ? "Revisione ogni giorno alle " : "Daily review at ") + schedule.time + " UTC";
    }

    if (lastError != null) {
      description = it ? "Revisione non riuscita. Controlla memoria e database." : lastError;
    }

    return {
      title,
      ...(it && { icon: "moon" }),
      status: lastError || pending ? "attention" : lastRun ? "ok" : "idle",
      description,
      metrics: [
        { label: it ? "Da valutare" : "To review", value: pending },
        { label: it ? "Ricordi esaminati" : "Last scan", value: lastRun?.scanned ?? 0 },
      ],
      items: Object.entries(counts).filter(([, count]) => count).map(([kind, count]) => ({
        id: kind,
        title: it ? kinds[kind] : kind,
        detail: count + (it ? " in attesa" : " pending"),
        status: "review",
      })),
    };
  }

  async microfrontendData(): Promise<ReflectionData> {
    const owner = this.owner;
    const state = owner ? await this.load(owner) : empty();
    const snapshot = {
      ...status(state),
      configured: Boolean(owner),
      listening: Boolean(this.stopped),
      reviewed: state.reviewed,
    };

    if (!owner) return { ...snapshot, findings: [] };

    const findings: Finding[] = [];
    try {
      for (const record of state.findings) {
        const finding = await resolveFinding(this.options.memory, owner, record);
        if (finding) findings.push(finding);
      }
    } catch {
      throw new ReviewError("Could not retrieve the evidence for review.");
    }

    const apply = async (operation: () => Promise<unknown>) => {
      await operation();

      return this.microfrontendData();
    };

    return {
      ...snapshot,
      findings,
      actions: {
        refresh: () => this.microfrontendData(),
        run: () => apply(() => this.run(owner, "manual")),
        schedule: (enabled, time) => apply(() => this.configure(owner, enabled, time)),
        apply: (id, selectedRef) => apply(() => this.review(owner, id, "applied", selectedRef)),
        dismiss: (id) => apply(() => this.review(owner, id, "dismissed")),
      },
    };
  }

  private async run(user: string, trigger: "manual" | "scheduled", signal?: AbortSignal) {
    const result = await this.change(user, async (state) => {
      signal?.throwIfAborted();
      const reviewed = new Set(state.reviewed.map((item) => item.id));
      const { findings, scanned } = await analyze(this.options.memory, user, reviewed);
      signal?.throwIfAborted();

      state.findings = findings;
      state.lastRun = { at: new Date().toISOString(), trigger, scanned };
      delete state.lastError;

      return status(state);
    });

    await this.notify({
      type: "reflection.completed",
      userId: user,
      data: { trigger, pending: result.pending },
    });

    return result;
  }

  private async review(user: string, id: string, decision: "applied" | "dismissed", selectedRef?: string) {
    const kind = await this.change(user, async (state) => {
      const item = state.findings.find((finding) => finding.id === id);
      if (!item) throw new ReviewError("This finding is no longer available. Refresh the review.");

      if (decision === "applied") await this.saveNote(user, item, selectedRef);

      state.reviewed.unshift({ id, kind: item.kind, decision, at: new Date().toISOString() });
      state.reviewed = state.reviewed.slice(0, MAX_DECISIONS);
      state.findings = state.findings.filter((finding) => finding.id !== id);

      return item.kind;
    });

    await this.notify({ type: "reflection." + decision, userId: user, data: { id, kind } });
  }

  private async saveNote(userId: string, record: Reference, selectedRef?: string) {
    const memory = this.options.memory;
    const finding = await resolveFinding(memory, userId, record);
    if (!finding) throw new ReviewError("The evidence changed. Run a fresh review.");

    let content = finding.proposal;
    if (record.kind === "contradiction") {
      const source = finding.evidence.find(({ ref }) => ref === selectedRef);
      if (!source) throw new ReviewError("Choose one of the source facts first.");

      content = confirmedFact(source.text);
    } else if (selectedRef !== undefined) {
      throw new ReviewError("This finding does not accept a replacement fact.");
    }

    // A retry after a failed database write must neither duplicate nor replace the note.
    const id = "night-reflection-" + record.id;
    const saved = await memory.get(id);
    if (saved) {
      if (saved.userId === userId && saved.metadata?.namespace === "night-reflection" &&
          saved.metadata.findingId === record.id && saved.content === content) return;

      throw new ReviewError("A different note already exists. The original was kept.");
    }

    await memory.remember({
      id,
      userId,
      kind: "semantic",
      content,
      createdAt: new Date(),
      metadata: {
        namespace: "night-reflection",
        findingId: record.id,
        category: record.kind,
        sources: record.sources,
      },
    });
  }

  private async configure(user: string, enabled: boolean, time: string) {
    if (typeof enabled !== "boolean" || typeof time !== "string" || !TIME.test(time)) {
      throw new ReviewError("Choose a daily time in HH:MM UTC.");
    }

    const schedule = { enabled, time };
    await this.change(user, async (state) => { state.schedule = schedule; });
    this.schedule(schedule);
  }

  private schedule({ enabled, time }: State["schedule"]) {
    clearTimeout(this.timer);
    this.timer = undefined;
    const owner = this.owner;
    if (!owner || !this.stopped || !enabled || !TIME.test(time)) return;

    const [hour, minute] = time.split(":").map(Number);
    const now = Date.now();
    const next = new Date(now);
    next.setUTCHours(hour, minute, 0, 0);
    if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);

    const timer = setTimeout(() => {
      if (this.timer !== timer) return;

      this.scheduled = this.tick(owner).finally(() => {
        if (this.timer === timer) this.schedule({ enabled, time });
      });
    }, next.getTime() - now);
    timer.unref?.();
    this.timer = timer;
  }

  private async tick(userId: string) {
    try {
      await this.run(userId, "scheduled");
    } catch {
      try {
        await this.change(userId, async (state) => { state.lastError = ERROR; });
      } catch {
        console.warn("Night Reflection could not record a scheduled review failure.");
      }

      await this.notify({ type: "reflection.failed", userId });
    }
  }

  private async load(user: string): Promise<State> {
    try {
      this.ready ??= this.options.database.init(structure).catch((error: unknown) => {
        this.ready = undefined;
        throw error;
      });
      await this.ready;
      const row = await this.options.database.get<Row>("reviews", user);

      return row?.state ?? empty();
    } catch {
      throw new ReviewError(ERROR);
    }
  }

  private async change<T>(user: string, operation: (state: State) => Promise<T>): Promise<T> {
    const request = (this.pending.get(user) ?? Promise.resolve()).then(async () => {
      const state = await this.load(user);
      const result = await operation(state);
      await this.options.database.set<Row>("reviews", user, { id: user, state });

      return result;
    });

    const done = request.then(() => undefined, () => undefined);
    this.pending.set(user, done);

    try {
      return await request;
    } catch (error) {
      if (error instanceof ReviewError) throw error;

      throw new ReviewError(ERROR);
    } finally {
      if (this.pending.get(user) === done) this.pending.delete(user);
    }
  }

  private async notify(event: EventInput) {
    try {
      await this.options.events?.publish(event);
    } catch {
      console.warn("Night Reflection saved a review but could not publish its event.");
    }
  }
}
