import { randomUUID } from "node:crypto";
import type { CapabilityCatalog } from "@plaios/core/domain";
import type { ResearchBrief } from "./contracts.js";
import { StudioError, httpsUrl } from "./episodes.js";

const relatedIds = new Set(["tiktok.series", "web.search", "telegram.send-media"]);
const mediaTags = new Set(["image", "images", "video", "media", "illustration", "storyboard"]);

export async function availableTools(discovery?: CapabilityCatalog): Promise<string[]> {
  if (!discovery) return [];

  try {
    const manifests = await discovery.discover();
    const tools = manifests.filter(({ id, tags, execution }) => {
      if (id === "creator.studio" || (id === "tiktok.series" && execution?.requiresApproval)) return false;

      return relatedIds.has(id) || tags?.some((tag) => mediaTags.has(tag));
    });

    return tools.map(({ id }) => id);
  } catch {
    // Local episode management remains available during a discovery outage.
    return [];
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function brief(data: unknown): ResearchBrief {
  const invalid = new StudioError("The research tool returned no usable sources.", "RESEARCH_FAILED");
  if (!record(data) || !record(data.episode) || !Array.isArray(data.videos)) {
    throw invalid;
  }

  const beat = data.episode.beat;
  if (typeof beat !== "string" || !beat.trim() || beat.length > 4_000) {
    throw invalid;
  }

  const references: ResearchBrief["references"] = [];
  for (const video of data.videos.slice(0, 12)) {
    if (!record(video)) continue;

    const url = httpsUrl(video.url);
    if (!url || !/(^|\.)tiktok\.com$/i.test(url.hostname)) continue;

    url.search = "";
    url.hash = "";
    const views = video.views;
    references.push({
      url: url.href,
      views: typeof views === "number" && Number.isSafeInteger(views) && views >= 0 ? views : null,
    });
  }

  if (!references.length) throw invalid;

  return { at: new Date().toISOString(), beat: beat.trim(), references };
}

async function fetchBrief(discovery: CapabilityCatalog | undefined, signal: AbortSignal) {
  const tool = await discovery?.get("tiktok.series");
  signal.throwIfAborted();

  if (tool?.manifest.id !== "tiktok.series" || tool.manifest.execution?.requiresApproval) {
    throw new StudioError(
      "Use the configured TikTok research tool through the host or add notes manually.",
      "RESEARCH_UNAVAILABLE",
    );
  }

  // Do not forward the draft, user identity, original message, session or caller metadata.
  const result = await tool.execute({ queries: null, maxVideos: 6 }, {
    runId: randomUUID(),
    callId: randomUUID(),
    startedAt: new Date(),
    signal,
  });

  if (!result.success) {
    throw new StudioError("The TikTok research tool could not return a brief.", "RESEARCH_FAILED");
  }

  return brief(result.data);
}

export async function research(discovery?: CapabilityCatalog, signal?: AbortSignal): Promise<ResearchBrief> {
  const timeout = AbortSignal.timeout(300_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  // A provider can ignore cancellation once it has submitted its network request.
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(combined.reason);
    combined.addEventListener("abort", cancel, { once: true });
  });

  try {
    combined.throwIfAborted();

    return await Promise.race([fetchBrief(discovery, combined), cancelled]);
  } catch (error) {
    if (signal?.aborted) throw new StudioError("Research cancelled.", "ABORTED");

    if (error instanceof StudioError) throw error;

    throw new StudioError("TikTok research failed. No references were saved.", "RESEARCH_FAILED");
  } finally {
    combined.removeEventListener("abort", cancel);
  }
}
