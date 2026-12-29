import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityResult,
  DatabaseRecord,
  DatabaseStructure,
  MainContext,
  MainContributor,
  MainSummary,
} from "@plaios/core/domain";
import { compare, seriesKey } from "./comparison.js";
import type {
  CreatorStudioInput,
  CreatorStudioOptions,
  CreatorStudioOutput,
  Episode,
  ResearchBrief,
  StudioDashboard,
} from "./contracts.js";
import { change, StudioError, validate } from "./episodes.js";
import { docs, manifest } from "./manifest.js";
import { availableTools, research } from "./research.js";

export type {
  Asset,
  Comparison,
  CreatorStudioInput,
  CreatorStudioOptions,
  CreatorStudioOutput,
  Episode,
  Metrics,
  Report,
  ResearchBrief,
  StudioDashboard,
} from "./contracts.js";

interface EpisodeRow extends DatabaseRecord {
  id: string;
  owner: string;
  seriesKey: string;
  updatedAt: string;
  episode: Episode;
}

const structure: DatabaseStructure = {
  tables: {
    episodes: {
      primaryKey: "id",
      columns: {
        id: { type: "string", required: true },
        owner: { type: "string", required: true },
        seriesKey: { type: "string", required: true },
        updatedAt: { type: "string", required: true },
        episode: { type: "json", required: true },
      },
      indexes: [
        { columns: ["owner", "updatedAt"] },
        { columns: ["owner", "seriesKey", "updatedAt"] },
      ],
    },
  },
};

function identified(userId: unknown): userId is string {
  return typeof userId === "string" && userId.length > 0 && userId.length <= 256
    && userId === userId.trim() && !/[\p{Cc}\p{Cf}]/u.test(userId)
    && !/^(?:guest|anon|anonymous)$/i.test(userId);
}

function checkSignal(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new StudioError("Creator Studio request cancelled.", "ABORTED");
  }
}

export class CreatorStudioCapability implements Capability<CreatorStudioInput, CreatorStudioOutput>, MainContributor {
  readonly manifest = manifest;
  private ready?: Promise<void>;
  private readonly pending = new Map<string, Promise<ReturnType<typeof change>>>();

  constructor(private readonly options: CreatorStudioOptions) {
    if (!options.database) {
      throw new Error("Creator Studio requires a database.");
    }
  }

  uiComponents() { return []; }
  docs() { return docs; }

  initialize() {
    this.ready ??= this.options.database.init(structure).catch(() => {
      this.ready = undefined;
      throw new StudioError("Could not open Creator Studio storage.", "STUDIO_STORAGE_ERROR");
    });

    return this.ready;
  }

  async execute(
    input: CreatorStudioInput,
    context: CapabilityExecutionContext,
  ): Promise<CapabilityResult<CreatorStudioOutput>> {
    const { userId, signal } = context;
    try {
      if (context.metadata?.guest) {
        throw new StudioError("Guests cannot use Creator Studio.", "GUEST_DENIED");
      }

      if (!identified(userId)) {
        throw new StudioError("Creator Studio requires an identified user.", "IDENTITY_REQUIRED");
      }

      validate(input);
      checkSignal(signal);

      if (input.action === "tools") {
        return { success: true, data: { tools: await availableTools(this.options.capabilityDiscovery) } };
      }

      await this.initialize();
      checkSignal(signal);

      if (input.action === "show") {
        const episode = await this.find(userId, input.episodeId!);

        return { success: true, data: { episode } };
      }

      if (input.action === "list" || input.action === "compare") {
        const records = await this.all(userId, input.series);
        if (input.action === "compare") {
          return { success: true, data: { comparison: compare(records, input.windowHours) } };
        }

        const episodes = records.map(({ id, series, title, status, updatedAt }) => ({
          id,
          series,
          title,
          status,
          updatedAt,
        }));

        return { success: true, data: { episodes } };
      }

      let brief: ResearchBrief | undefined;
      if (input.action === "research") {
        const episode = await this.find(userId, input.episodeId!);
        if (seriesKey(episode.series) !== "go2match" || (this.options.ownerId && userId !== this.options.ownerId)) {
          throw new StudioError("TikTok research is available for the owner's go2match series only.", "RESEARCH_UNAVAILABLE");
        }

        // Do the slow lookup before joining the write queue. Re-read the current draft when saving.
        brief = await research(this.options.capabilityDiscovery, signal);
      }

      const { episode, type } = await this.write(userId, input, signal, brief);
      try {
        await this.options.events?.publish({
          type,
          userId,
          correlationId: episode.id,
          data: { status: episode.status },
        });
      } catch {
        console.warn("[creator-studio] Saved the edit, but event delivery failed.");
      }

      return { success: true, data: { episode } };
    } catch (error) {
      if (error instanceof StudioError) {
        return { success: false, error: { code: error.code, message: error.message, retryable: false } };
      }

      return {
        success: false,
        error: {
          code: "STUDIO_STORAGE_ERROR",
          message: "Could not confirm the change. Check the episode before retrying.",
          retryable: false,
        },
      };
    }
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const title = "Creator Studio";

    if (!identified(userId) || signal?.aborted || (this.options.ownerId && userId !== this.options.ownerId)) {
      return { title, status: "idle" };
    }

    const it = locale === "it";
    const episodes = await this.all(userId);
    const ready = episodes.filter(({ status }) => status === "ready").length;
    const active = episodes.filter(({ status }) => status !== "published").length;
    const description = episodes.length
      ? "Segui la produzione e i risultati degli episodi."
      : "Crea il primo episodio della tua serie.";

    return {
      title,
      ...(it && { icon: "clapperboard" }),
      description: it ? description : "Recent episodes and production stages.",
      status: active ? "busy" : episodes.length ? "ok" : "idle",
      metrics: [
        { label: it ? "In lavorazione" : "In progress", value: active - ready },
        { label: it ? "Pronti" : "Ready", value: ready },
        {
          label: it ? "Con risultati" : "With results",
          value: episodes.filter(({ reports }) => reports.length).length,
        },
      ],
      items: episodes.slice(0, 5).map(({ id, title, series, status }) => ({
        id,
        title,
        detail: series,
        status,
      })),
    };
  }

  async microfrontendData(): Promise<StudioDashboard> {
    const userId = this.options.ownerId;
    if (!identified(userId)) return { ownerConfigured: false, episodes: [], tools: [] };

    const [episodes, tools] = await Promise.all([
      this.all(userId),
      availableTools(this.options.capabilityDiscovery),
    ]);

    return {
      ownerConfigured: true,
      episodes,
      tools,
      actions: {
        refresh: () => this.microfrontendData(),
        apply: async (input) => {
          const result = await this.execute(input, {
            userId,
            runId: "creator-studio-ui",
            callId: "apply",
            startedAt: new Date(),
          });
          if (!result.success) throw new Error(result.error.message);

          if (!("episode" in result.data)) throw new Error("Choose an episode edit.");

          return result.data.episode;
        },
      },
    };
  }

  private async all(owner: string, series?: string | null) {
    await this.initialize();
    const rows = await this.options.database.get<EpisodeRow>("episodes", {
      where: series ? { owner, seriesKey: seriesKey(series) } : { owner },
      orderBy: [{ field: "updatedAt", direction: "desc" }],
    }).catch(() => {
      throw new StudioError("Could not load episodes.", "STUDIO_STORAGE_ERROR");
    });

    return rows.map(({ episode }) => episode);
  }

  private async find(owner: string, id: string) {
    const [row] = await this.options.database.get<EpisodeRow>("episodes", { where: { owner, id } });
    if (!row) {
      throw new StudioError("Episode not found.", "EPISODE_NOT_FOUND");
    }

    return row.episode;
  }

  private async write(owner: string, input: CreatorStudioInput, signal?: AbortSignal, brief?: ResearchBrief) {
    const previous = this.pending.get(owner) ?? Promise.resolve();
    const operation = previous.catch(() => undefined).then(async () => {
      checkSignal(signal);
      const current = input.action === "create" ? undefined : await this.find(owner, input.episodeId!);
      const result = change(input, current, brief);
      const { episode } = result;
      const row = {
        id: episode.id,
        owner,
        seriesKey: seriesKey(episode.series),
        updatedAt: episode.updatedAt,
        episode,
      };
      checkSignal(signal);

      if (current) await this.options.database.set("episodes", episode.id, row);
      else await this.options.database.add("episodes", row);

      return result;
    });

    this.pending.set(owner, operation);
    try {
      return await operation;
    } finally {
      if (this.pending.get(owner) === operation) this.pending.delete(owner);
    }
  }
}
