import { randomUUID } from "node:crypto";
import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  HomeContext,
  HomeContributor,
  HomeItem,
  InputInterface,
  InputListener,
  MainContext,
  MainContributor,
  MainSummary,
} from "@plaios/core/domain";
import type {
  Dashboard,
  MissionInput,
  MissionOptions,
  MissionOutput,
  MissionStatus,
  MissionView,
} from "./contracts.js";
import { documentation, manifest } from "./manifest.js";
import { MissionError, MissionPolicy, validateCommand } from "./plan.js";
import { finished, MissionStore, view } from "./store.js";
import { MissionWorker } from "./worker.js";

export type {
  Dashboard,
  MissionInput,
  MissionOptions,
  MissionOutput,
  MissionPlan,
  MissionStep,
  MissionView,
} from "./contracts.js";

const newsAge = 3 * 24 * 60 * 60 * 1_000;
/** Approvals already reach the home from the approval center. */
const outcomes: Partial<Record<MissionStatus, string>> = {
  verified: "Missione completata",
  failed: "Missione non riuscita",
  uncertain: "Esito da verificare",
  expired: "Missione scaduta",
};

const interactive = new Set(["telegram", "web", "web-chat", "chat", "cli", "desktop", "voice-live", "openrouter-api"]);

function identified(userId: unknown): userId is string {
  return typeof userId === "string" && userId.trim() === userId && userId.length > 0 &&
    userId.length <= 256 && !/\p{Cc}|\p{Cf}/u.test(userId) && !/^(?:guest|anon|anonymous)$/i.test(userId);
}

function italianMissionDetail({ status, detail }: MissionView) {
  if (status === "running") return detail.replace(/^Checking /, "Verifica in corso · ");

  const description = {
    queued: "In coda per l’esecuzione.",
    waiting: "In attesa dei prerequisiti.",
    retrying: "Nuovo tentativo programmato.",
    approval: "Decidi se procedere in Approvazioni.",
    paused: "Missione in pausa.",
    verified: "Tutti i passaggi sono stati verificati.",
    failed: "Missione non riuscita. Controlla i passaggi.",
    uncertain: "Esito incerto. Verifica prima di riprovare.",
    expired: "Tempo scaduto.",
    cancelled: "Missione annullata. Verifica eventuali effetti esterni.",
  }[status];

  return detail.endsWith("Notification delivery could not be confirmed.")
    ? description + " Consegna della notifica non confermata."
    : description;
}

export class MissionControl implements
  InputInterface,
  Capability<MissionInput, MissionOutput>,
  MainContributor,
  HomeContributor {
  readonly channel = "missions";
  readonly manifest = manifest;
  private readonly store: MissionStore;
  private readonly policy: MissionPolicy;
  private readonly worker: MissionWorker;

  constructor(private readonly options: MissionOptions) {
    if (!options.database || !options.capabilityDiscovery) {
      throw new MissionError("Mission Control needs both a database and discovery.");
    }

    this.store = new MissionStore(options.database);
    this.policy = new MissionPolicy(options);
    this.worker = new MissionWorker(this.store, this.policy, options);
  }

  start(listener: InputListener): Promise<void> {
    return this.worker.start(listener);
  }

  stop(): Promise<void> {
    return this.worker.stop();
  }

  uiComponents() {
    return [];
  }

  docs(): string {
    return documentation(this.policy.calls.join(", "));
  }

  async execute(
    input: MissionInput,
    context: CapabilityExecutionContext,
  ): Promise<CapabilityResult<MissionOutput>> {
    try {
      const { userId, metadata } = context;

      if (!identified(userId) || metadata?.guest) {
        throw new MissionError("An identified non-guest user is required.", "IDENTITY_REQUIRED");
      }

      if (metadata?.proactive || (metadata?.channel != null && !interactive.has(String(metadata.channel)))) {
        throw new MissionError("Manage missions directly from your chat or dashboard.", "UNTRUSTED_ORIGIN");
      }

      validateCommand(input);

      const data = await this.store.serial(async () => {
        if (context.signal?.aborted) {
          throw new MissionError("Request cancelled.", "ABORTED");
        }

        if (input.action === "list") {
          return { mission: null, missions: await this.store.recent(userId) };
        }

        if (input.action === "create") {
          const mission = await this.create(input, userId, context);

          return { mission, missions: [] };
        }

        const mission = await this.store.get(input.id!, userId);

        if (!mission) {
          throw new MissionError("Mission not found.", "MISSION_NOT_FOUND");
        }

        if (input.action !== "get") {
          await this.worker.control(input.action, mission);
        }

        return { mission: view(mission), missions: [] };
      });

      return { success: true, data };
    } catch (error) {
      const problem = error instanceof MissionError
        ? error
        : new MissionError("Could not confirm the operation. Check your missions.", "MISSION_UNAVAILABLE");

      return {
        success: false,
        error: {
          code: problem.code,
          message: problem.message,
          retryable: false,
        },
      };
    }
  }

  private async create(
    input: MissionInput,
    userId: string,
    context: CapabilityExecutionContext,
  ): Promise<MissionView> {
    const origin = JSON.stringify([context.runId, context.callId]);
    const existing = await this.store.fromCall(userId, origin);

    if (existing) return view(existing);

    const active = await this.store.active(userId);

    if (active.length >= 25) {
      throw new MissionError("Close a mission before creating more than 25 active missions.");
    }

    const mission = await this.policy.plan(input, userId, origin, Boolean(this.options.events));

    for (const id of mission.dependsOn) {
      const prerequisite = await this.store.get(id, userId);

      if (!prerequisite || (finished(prerequisite) && prerequisite.status !== "verified")) {
        throw new MissionError("Prerequisite not found or closed without verification.");
      }
    }

    if (context.signal?.aborted) {
      throw new MissionError("Request cancelled.", "ABORTED");
    }

    this.worker.watch(mission.waitFor?.type);
    await this.store.save(mission);
    this.worker.wake();

    return view(mission);
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const title = "Mission Control";

    if (!identified(userId) || userId !== this.options.ownerId || signal?.aborted) {
      return { title, status: "idle" };
    }

    const it = locale === "it";
    const missions = await this.store.serial(() => this.store.recent(userId));
    const active = missions.filter((mission) => !finished(mission));
    const attention = missions.filter(({ status }) =>
      ["approval", "uncertain", "failed", "expired"].includes(status),
    );
    const verified = missions.filter(({ status }) => status === "verified");
    const description = missions.length
      ? "Segui le missioni e controlla i risultati verificati."
      : "Crea una missione da eseguire in background.";

    return {
      title,
      ...(it && { icon: "list-checks" }),
      status: attention.length ? "attention" : active.length ? "busy" : verified.length ? "ok" : "idle",
      description: it ? description : "Recent background work and verified results",
      metrics: [
        { label: it ? "Attive" : "Active", value: active.length },
        { label: it ? "Verificate" : "Verified", value: verified.length },
        { label: it ? "Da esaminare" : "Review", value: attention.length },
      ],
      items: missions.slice(0, 5).map((mission) => ({
        id: mission.id,
        title: mission.goal,
        detail: it ? italianMissionDetail(mission) : mission.detail,
        status: mission.status,
      })),
    };
  }

  async homeItems({ userId, signal }: HomeContext): Promise<HomeItem[]> {
    if (!identified(userId) || userId !== this.options.ownerId || signal?.aborted) return [];

    const missions = await this.store.serial(() => this.store.recent(userId));

    return missions.flatMap((mission) => {
      const outcome = outcomes[mission.status];
      if (!outcome || Date.now() - Date.parse(mission.updatedAt) > newsAge) return [];

      return [{
        id: `${mission.id}-${mission.status}`,
        kind: "news" as const,
        title: `${outcome}: ${mission.goal}`.slice(0, 500),
        detail: italianMissionDetail(mission),
        at: mission.updatedAt,
        ...(mission.status === "verified" ? {} : {
          prompt: `La missione "${mission.goal}" non è andata a buon fine. Controlla cosa è successo e proponimi come procedere.`.slice(0, 4_000),
        }),
      }];
    });
  }

  async microfrontendData(): Promise<Dashboard> {
    const owner = this.options.ownerId;
    const dashboard: Dashboard = {
      listening: this.worker.listening,
      ownerConfigured: identified(owner),
      eventsEnabled: Boolean(this.options.events),
      outputChannel: this.policy.outputChannel,
      operations: [],
      missions: [],
    };

    if (!identified(owner)) return dashboard;

    const refresh = () => this.store.serial(() => this.store.recent(owner));
    const run = async (input: MissionInput) => {
      const result = await this.execute(input, {
        runId: randomUUID(),
        callId: randomUUID(),
        userId: owner,
        startedAt: new Date(),
        metadata: { channel: "web" },
      });

      if (!result.success) {
        throw new MissionError(result.error.message, result.error.code);
      }

      return result.data.mission!;
    };

    return {
      ...dashboard,
      operations: await this.policy.operations(),
      missions: await refresh(),
      queries: { refresh },
      actions: {
        create: (plan) => run({ ...plan, action: "create" }),
        async control(action, id) {
          if (!["pause", "resume", "cancel"].includes(action)) {
            throw new MissionError("Invalid mission control.");
          }

          return run({ action, id });
        },
      },
    };
  }
}
