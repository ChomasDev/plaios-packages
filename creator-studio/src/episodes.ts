import { randomUUID } from "node:crypto";
import {
  actions,
  engagementFields,
  stages,
  type CreatorStudioInput,
  type Episode,
  type Metrics,
  type ResearchBrief,
} from "./contracts.js";

export class StudioError extends Error {
  constructor(message: string, readonly code = "VALIDATION_ERROR") {
    super(message);
  }
}

const draftFields = ["title", "episodeScript", "research", "hooks"];
const allowed: Record<CreatorStudioInput["action"], readonly string[]> = {
  list: ["series"],
  tools: [],
  show: ["episodeId"],
  create: ["series", ...draftFields],
  edit: ["episodeId", ...draftFields],
  research: ["episodeId"],
  select_hook: ["episodeId", "hook"],
  set_status: ["episodeId", "status"],
  add_asset: ["episodeId", "assetKind", "reference"],
  record_delivery: ["episodeId", "assetId", "delivery"],
  record_publication: ["episodeId", "reference"],
  record_results: ["episodeId", "metrics", "windowHours"],
  compare: ["series", "windowHours"],
};

const fields = new Set(["action", ...Object.values(allowed).flat()]);
const metricFields = new Set(["views", ...engagementFields]);

function text(value: unknown, label: string, limit: number, allowEmpty = false): string {
  if (typeof value !== "string" || value.length > limit || value.includes("\0")) {
    throw new StudioError(`${label} must be text of at most ${limit} characters.`);
  }

  const clean = value.normalize("NFC").trim();
  if (!allowEmpty && !clean) {
    throw new StudioError(`${label} cannot be empty.`);
  }

  return clean;
}

export function validate(input: CreatorStudioInput) {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || !actions.includes(input.action)) {
    throw new StudioError("Choose a supported Creator Studio action.");
  }

  const permitted = allowed[input.action];
  for (const [key, value] of Object.entries(input)) {
    if (!fields.has(key) || (key !== "action" && value != null && !permitted.includes(key))) {
      throw new StudioError("Use only the fields for this action. Leave unused fields null.");
    }
  }

  if (permitted.includes("episodeId")) text(input.episodeId, "Episode ID", 80);

  if (input.action === "create" || input.action === "compare" || input.series != null) {
    text(input.series, "Series", 120);
  }

  if (input.windowHours != null && (!Number.isSafeInteger(input.windowHours) || input.windowHours < 1)) {
    throw new StudioError("The measurement window must be a positive whole number of hours.");
  }
}

export function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 2_048 || !/^https:\/\//i.test(value)) return;

  const url = URL.parse(value);

  if (url && !url.username && !url.password) return url;
}

function readMetrics(input: unknown): Metrics {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || !Object.hasOwn(input, "views")) {
    throw new StudioError("Record a view count supplied by the user.");
  }

  for (const [name, value] of Object.entries(input)) {
    if (!metricFields.has(name)) throw new StudioError("Unknown metric.");

    if (name !== "views" && value === null) continue;

    if (!Number.isSafeInteger(value) || value < 0) {
      throw new StudioError("Use non-negative whole counts and leave unknown engagement fields blank.");
    }
  }

  return { ...input } as Metrics;
}

function editDraft(episode: Episode, input: CreatorStudioInput) {
  if (input.action === "create" || input.title != null) {
    episode.title = text(input.title, "Title", 160);
  }

  if (input.research != null) episode.research = text(input.research, "Research notes", 12_000, true);

  if (input.episodeScript != null) episode.script = text(input.episodeScript, "Script", 30_000, true);

  if (input.hooks != null) {
    if (!Array.isArray(input.hooks) || input.hooks.length > 12) {
      throw new StudioError("Supply up to 12 hooks.");
    }

    const hooks = Array.from(input.hooks, (line) => text(line, "Hook", 400));
    if (new Set(hooks).size !== hooks.length || hooks.some((line) => /[\r\n]/.test(line))) {
      throw new StudioError("Use one distinct opening per line.");
    }

    episode.hooks = hooks;

    if (episode.selectedHook && !hooks.includes(episode.selectedHook)) episode.selectedHook = null;
  }

  if (episode.status === "ready" && (!episode.script || !episode.selectedHook)) {
    episode.status = "scripting";
  }
}

export function change(input: CreatorStudioInput, current?: Episode, brief?: ResearchBrief) {
  const now = new Date().toISOString();
  const episode: Episode = current ? structuredClone(current) : {
    id: randomUUID(),
    series: text(input.series, "Series", 120),
    title: "",
    script: "",
    hooks: [],
    selectedHook: null,
    research: "",
    briefs: [],
    assets: [],
    reports: [],
    publication: null,
    status: "research",
    createdAt: now,
    updatedAt: now,
  };
  episode.updatedAt = now;

  switch (input.action) {
    case "create":
    case "edit": {
      const empty = input.title == null && input.episodeScript == null && input.research == null && input.hooks == null;
      if (input.action === "edit" && empty) {
        throw new StudioError("Supply at least one draft field to edit.");
      }

      editDraft(episode, input);
      const type = input.action === "create" ? "creator.episode.created" : "creator.episode.updated";

      return { episode, type };
    }
    case "research": {
      if (!brief) throw new StudioError("No research brief was available.", "RESEARCH_FAILED");

      episode.briefs.unshift(brief);

      return { episode, type: "creator.research.saved" };
    }
    case "select_hook": {
      const hook = text(input.hook, "Hook", 400);
      if (!episode.hooks.includes(hook)) {
        throw new StudioError("Select one of the saved hooks.");
      }

      episode.selectedHook = hook;

      return { episode, type: "creator.hook.selected" };
    }
    case "set_status": {
      if (!input.status || !stages.includes(input.status) || episode.publication) {
        throw new StudioError("Select a production stage for an unpublished episode.");
      }

      if (input.status === "ready" && (!episode.script || !episode.selectedHook)) {
        throw new StudioError("Save the script and select a hook before marking this episode ready.");
      }

      episode.status = input.status;

      return { episode, type: "creator.status.changed" };
    }
    case "add_asset": {
      const kind = input.assetKind;
      const reference = text(input.reference, "Asset reference", 2_048);
      if (kind !== "image" && kind !== "video") {
        throw new StudioError("Choose image or video.");
      }

      if (/^(data|javascript|vbscript):|[\r\n]/i.test(reference)) {
        throw new StudioError("Save a filename, path or reference without embedded content.");
      }

      episode.assets.push({ id: randomUUID(), kind, reference, deliveries: [] });

      return { episode, type: "creator.asset.added" };
    }
    case "record_delivery": {
      const id = text(input.assetId, "Asset ID", 80);
      const asset = episode.assets.find((item) => item.id === id);
      if (!asset) {
        throw new StudioError("Asset not found in this episode.", "ASSET_NOT_FOUND");
      }

      asset.deliveries.push({ at: now, note: text(input.delivery, "Delivery note", 1_000) });

      return { episode, type: "creator.delivery.recorded" };
    }
    case "record_publication": {
      const url = httpsUrl(input.reference);
      if (!url || episode.publication) {
        throw new StudioError("Provide the original HTTPS link for an episode without a recorded publication.");
      }

      episode.publication = { url: url.href, recordedAt: now, hook: episode.selectedHook };
      episode.status = "published";

      return { episode, type: "creator.publication.recorded" };
    }
    case "record_results": {
      episode.reports.unshift({
        source: "manual",
        recordedAt: now,
        windowHours: input.windowHours ?? null,
        hook: episode.publication ? episode.publication.hook : episode.selectedHook,
        metrics: readMetrics(input.metrics),
      });

      return { episode, type: "creator.results.recorded" };
    }
    default:
      throw new StudioError("Choose an episode edit.");
  }
}
