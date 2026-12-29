import type {
  Capability,
  CapabilityResult,
  DomainEvent,
  InputListener,
} from "@plaios/core/domain";
import type { Control, MissionOptions, MissionStatus } from "./contracts.js";
import { argumentsOf, MissionError, MissionPolicy, readPath } from "./plan.js";
import { finished, MissionStore, type Mission, type SavedStep } from "./store.js";

const MAX_RUNNING = 4;
const MAX_WAIT_MS = 5 * 60_000;

function current(mission: Mission): SavedStep {
  const step = mission.steps.find((step) => !step.verifiedAt);

  if (!step) {
    throw new MissionError("Missing active step.");
  }

  return step;
}

const titles: Partial<Record<MissionStatus, string>> = {
  verified: "Missione verificata",
  approval: "Missione in attesa di approvazione nel pannello",
  failed: "Missione non verificata",
  expired: "Missione scaduta",
  uncertain: "Esito incerto, controlla prima di ripetere l’azione",
};

function notification(mission: Mission): string {
  const title = titles[mission.status];
  const checked = mission.steps.filter((step) => step.verifiedAt);
  const pending = mission.steps[checked.length];
  const last = checked.at(-1);
  const summary = last
    ? `✓ ${last.title} · ${last.path} = ${last.equals}`
    : undefined;

  return [
    `${title} · ${mission.goal}`,
    `${checked.length}/${mission.steps.length} passi verificati`,
    summary,
    pending && `Passo in sospeso · ${pending.title}`,
  ].filter(Boolean).join("\n");
}

export class MissionWorker {
  private loop?: Promise<void>;
  private stopping = false;
  private changed = false;
  private wakeUp?: () => void;
  private readonly subscriptions = new Map<string, () => void>();
  private readonly running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private readonly notices: Mission[] = [];

  constructor(
    private readonly store: MissionStore,
    private readonly policy: MissionPolicy,
    private readonly options: MissionOptions,
  ) {}

  get listening(): boolean {
    return Boolean(this.loop) && !this.stopping;
  }

  async start(listener: InputListener): Promise<void> {
    if (this.loop) {
      throw new Error("Mission Control is already running.");
    }

    this.stopping = false;
    this.loop = this.work(listener).finally(async () => {
      this.stopping = true;

      for (const unsubscribe of this.subscriptions.values()) unsubscribe();
      this.subscriptions.clear();

      for (const task of this.running.values()) task.abort.abort();
      await Promise.allSettled([...this.running.values()].map(({ done }) => done));
      this.loop = undefined;
    });

    return this.loop;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.wake();
    await this.loop;
  }

  wake(): void {
    this.changed = true;
    this.wakeUp?.();
  }

  watch(type?: string): void {
    if (!type || !this.options.events || !this.listening || this.subscriptions.has(type)) return;

    const remove = this.options.events.subscribe(type, (event) => this.receive(event));
    this.subscriptions.set(type, remove);
  }

  async control(action: Control, mission: Mission): Promise<void> {
    if (finished(mission)) {
      throw new MissionError("This mission is closed. Review its final result.", "MISSION_CLOSED");
    }

    if (action === "resume") {
      if (mission.status !== "paused" && mission.status !== "approval") {
        throw new MissionError("Only a paused or approval-pending mission can resume.");
      }

      await this.move(mission, "queued", "Resuming from the last verified step.");
      return;
    }

    const busy = mission.status === "running" && !current(mission).retrySafe;

    if (action === "pause" && (busy || mission.status === "approval")) {
      throw new MissionError("This operation must finish or receive a gate decision first.");
    }

    if (action === "cancel") {
      await this.move(mission, "cancelled", busy
        ? "Cancelled during an operation. Check its external effect manually."
        : "Cancelled by the user.");
    } else {
      await this.move(mission, "paused", "Paused by the user.");
    }

    this.running.get(mission.id)?.abort.abort();
  }

  // This loop belongs to input.start, not the Telegram or HTTP turn that queued work.
  private async work(listener: InputListener): Promise<void> {
    let startup = true;

    while (!this.stopping) {
      this.changed = false;
      const next = await this.store.serial(() => this.sweep(startup));
      startup = false;

      for (const mission of this.notices.splice(0)) {
        void this.deliver(listener, mission).catch(() => {
          console.warn("[missions] Failed to record notification status.");
        });
      }

      if (this.changed || this.stopping) continue;

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => this.wakeUp?.(), Math.max(1, next - Date.now()));
        timer.unref();
        this.wakeUp = () => {
          clearTimeout(timer);
          this.wakeUp = undefined;
          resolve();
        };
      });
    }
  }

  private async sweep(startup: boolean): Promise<number> {
    const active = await this.store.active();
    const types = new Set(["approval.granted", "approval.denied"]);

    for (const mission of active) {
      if (mission.waitFor && !mission.eventReceivedAt) types.add(mission.waitFor.type);
    }

    for (const type of types) this.watch(type);

    for (const [type, remove] of this.subscriptions) {
      if (types.has(type)) continue;

      remove();
      this.subscriptions.delete(type);
    }

    let next = Date.now() + MAX_WAIT_MS;

    for (const mission of active) {
      if (this.stopping) break;

      const deadline = Date.parse(mission.deadline);
      next = Math.min(next, deadline);

      if (this.running.has(mission.id)) continue;

      if (mission.status === "running") {
        await this.retry(mission, "Interrupted before the result was recorded.", true);
        continue;
      }

      if (deadline <= Date.now()) {
        await this.move(mission, "expired", "Deadline reached.");
        continue;
      }

      if (mission.status === "paused") continue;

      // A pending approval never ran the target. Recheck the same gated input after restart.
      if (mission.status === "approval") {
        if (!startup) continue;

        await this.move(mission, "queued", "Rechecking the gate after restart.");
      }

      if (mission.nextAttemptAt && Date.parse(mission.nextAttemptAt) > Date.now()) {
        next = Math.min(next, Date.parse(mission.nextAttemptAt));
        continue;
      }

      if (this.running.size >= MAX_RUNNING || !(await this.canStart(mission))) continue;

      await this.dispatch(mission);
    }

    return next;
  }

  private async canStart(mission: Mission): Promise<boolean> {
    let waiting = Boolean(mission.waitFor && !mission.eventReceivedAt);

    for (const id of mission.dependsOn) {
      const parent = await this.store.get(id, mission.userId);

      if (!parent || (finished(parent) && parent.status !== "verified")) {
        await this.move(mission, "failed", "A prerequisite mission did not pass verification.");
        return false;
      }

      if (parent.status !== "verified") waiting = true;
    }

    if (waiting && mission.status !== "waiting") {
      await this.move(mission, "waiting", "Waiting for prerequisites.");
    }

    return !waiting;
  }

  private async dispatch(mission: Mission): Promise<void> {
    const step = current(mission);
    const resolved = await this.policy.resolve(step).catch(() => undefined);

    if (this.stopping) return;

    if (Date.now() >= Date.parse(mission.deadline)) {
      await this.move(mission, "expired", "Deadline reached.");
      return;
    }

    if (!resolved || resolved.target.manifest.version !== step.version ||
        resolved.operation.retrySafe !== step.retrySafe) {
      await this.move(mission, "failed", "The operation is no longer available with the same policy.");
      return;
    }

    if (step.attempts >= this.policy.maxAttempts) {
      await this.move(mission, "failed", "Attempt limit reached.");
      return;
    }

    // Persist the claim before a side effect. A crash here must never replay an unsafe step.
    step.attempts++;
    delete mission.nextAttemptAt;
    await this.move(mission, "running", `Checking ${step.title}`);

    if (this.stopping || Date.now() >= Date.parse(mission.deadline)) {
      step.attempts--;
      await this.move(mission, "queued", "Stopped before dispatch.");
      return;
    }

    const abort = new AbortController();
    const done = this.runStep(mission, resolved.target, abort)
      .catch(() => console.warn("[missions] Could not record a step. Recovering from its checkpoint."))
      .finally(() => {
        this.running.delete(mission.id);
        this.wake();
      });
    this.running.set(mission.id, { abort, done });
  }

  private async runStep(mission: Mission, target: Capability, abort: AbortController): Promise<void> {
    const step = current(mission);
    const timeout = Math.min(
      this.policy.timeoutMs,
      target.manifest.execution?.timeoutMs ?? Infinity,
      Date.parse(mission.deadline) - Date.now(),
    );
    const timer = setTimeout(() => abort.abort(), Math.max(1, timeout));
    const interrupted = new Promise<undefined>((resolve) => {
      abort.signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    let outcome: CapabilityResult | undefined;

    try {
      const call = target.execute(argumentsOf(step), {
        runId: mission.id,
        callId: `${mission.id}:${mission.steps.indexOf(step)}`,
        sessionId: `mission-${mission.id}`,
        userId: mission.userId,
        startedAt: new Date(),
        signal: abort.signal,
        metadata: { channel: "missions", missionId: mission.id },
      });
      outcome = await Promise.race([call, interrupted]);
    } catch {
      // The target may have committed an effect even when the response was lost.
      outcome = undefined;
    } finally {
      clearTimeout(timer);
    }

    if (this.stopping) return;

    await this.store.serial(async () => {
      const saved = await this.store.get(mission.id, mission.userId);

      if (saved?.status !== "running" || this.stopping) return;

      await this.check(saved, outcome);
    });
  }

  private async check(mission: Mission, result?: CapabilityResult): Promise<void> {
    const step = current(mission);

    if (!result) {
      await this.retry(mission, "The capability did not confirm an outcome.", true);
      return;
    }

    if (Date.now() >= Date.parse(mission.deadline)) {
      await this.move(mission, "expired", "The result arrived after the deadline.");
      return;
    }

    if (!result.success) {
      const details = result.error.details;
      const approvalId = details && typeof details === "object" && "approvalId" in details
        ? details.approvalId
        : undefined;

      if (result.error.code === "APPROVAL_REQUIRED" && typeof approvalId === "string" && approvalId) {
        const notify = mission.approvalId !== approvalId;
        step.attempts--;
        mission.approvalId = approvalId;
        await this.move(mission, "approval", "Awaiting a decision in the approval panel.");

        if (notify) this.notices.push(mission);

        return;
      }

      if (result.error.retryable) {
        await this.retry(mission, "The capability reported a temporary failure.", true);
        return;
      }

      await this.move(mission, "failed", "The capability declined or failed this step.");
      return;
    }

    const value = readPath(step, result.data);

    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
      step.observed = value;
    }

    if (value !== step.equals) {
      await this.retry(mission, "The result did not match the verification criterion.", false);
      return;
    }

    step.verifiedAt = new Date().toISOString();
    delete mission.approvalId;

    if (step !== mission.steps.at(-1)) {
      await this.move(mission, "queued", "Checkpoint verified. Ready for the next step.");
      return;
    }

    await this.move(mission, "verified", "Every step passed verification.");
  }

  private async retry(mission: Mission, reason: string, ambiguous: boolean): Promise<void> {
    const step = current(mission);

    if (!step.retrySafe) {
      await this.move(mission, ambiguous ? "uncertain" : "failed", `${reason} No automatic repeat.`);
      return;
    }

    if (Date.now() >= Date.parse(mission.deadline)) {
      await this.move(mission, "expired", "Deadline reached.");
      return;
    }

    if (step.attempts >= this.policy.maxAttempts) {
      await this.move(mission, "failed", `${reason} Attempt limit reached.`);
      return;
    }

    const delay = Math.min(MAX_WAIT_MS, this.policy.retryMs * 2 ** (step.attempts - 1));
    mission.nextAttemptAt = new Date(Date.now() + delay).toISOString();
    await this.move(mission, "retrying", reason);
  }

  private async receive(event: DomainEvent): Promise<void> {
    if (this.stopping || !event.userId) return;

    await this.store.serial(async () => {
      for (const mission of await this.store.active(event.userId)) {
        if (mission.status === "approval" && mission.approvalId === event.data.approvalId) {
          if (event.type === "approval.granted") {
            await this.move(mission, "queued", "Rechecking the approved operation.");
          }

          if (event.type === "approval.denied") {
            await this.move(mission, "failed", "The operation was declined.");
          }
        }

        const wait = mission.waitFor;

        if (!wait || mission.eventReceivedAt || wait.type !== event.type ||
            wait.source !== event.source || wait.correlationId !== event.correlationId ||
            !(Date.parse(event.at) >= Date.parse(mission.createdAt))) continue;

        mission.eventReceivedAt = event.at;
        await this.store.save(mission);
        this.wake();
      }
    });
  }

  private async move(mission: Mission, status: MissionStatus, detail: string): Promise<void> {
    mission.status = status;
    mission.detail = detail;

    if (finished(mission)) {
      delete mission.approvalId;
      delete mission.nextAttemptAt;
    }

    await this.store.save(mission);

    if (finished(mission) && status !== "cancelled") this.notices.push(mission);

    this.wake();
  }

  private async deliver(listener: InputListener, mission: Mission): Promise<void> {
    const event = {
      type: `mission.${mission.status}`,
      userId: mission.userId,
      correlationId: mission.id,
      data: { status: mission.status, steps: mission.steps.length },
    };
    await this.options.events?.publish(event).catch(() => {
      console.warn("[missions] Could not publish a state change.");
    });

    if (this.stopping || mission.userId !== this.options.ownerId) return;

    try {
      await listener({
        id: `mission-${mission.id}-${mission.approvalId ?? mission.status}`,
        sessionId: `mission-${mission.id}`,
        channel: "missions",
        text: notification(mission),
        userId: mission.userId,
        createdAt: new Date(),
        metadata: {
          notificationOnly: true,
          proactive: true,
          preferredOutputChannel: this.policy.outputChannel,
          missionId: mission.id,
          status: mission.status,
        },
      });
    } catch {
      await this.store.serial(async () => {
        const saved = await this.store.get(mission.id, mission.userId);

        if (saved?.status !== mission.status) return;

        saved.detail += " Notification delivery could not be confirmed.";
        await this.store.save(saved);
      });
    }
  }
}
