import type { CapabilityCatalog, Database, EventBus } from "@plaios/core/domain";

export interface CreatorStudioOptions {
  database: Database;
  ownerId?: string;
  events?: EventBus;
  capabilityDiscovery?: CapabilityCatalog;
}

export const actions = [
  "list", "show", "create", "edit", "tools", "research", "select_hook",
  "add_asset", "record_delivery", "set_status", "record_publication", "record_results", "compare",
] as const;

export const stages = ["research", "scripting", "production", "ready"] as const;
export const engagementFields = ["likes", "comments", "shares", "saves"] as const;

export type Metrics = { views: number } & Partial<Record<(typeof engagementFields)[number], number | null>>;

export interface CreatorStudioInput {
  action: (typeof actions)[number];
  episodeId?: string | null;
  series?: string | null;
  title?: string | null;
  research?: string | null;
  episodeScript?: string | null;
  hooks?: string[] | null;
  hook?: string | null;
  status?: (typeof stages)[number] | null;
  assetKind?: "image" | "video" | null;
  assetId?: string | null;
  reference?: string | null;
  delivery?: string | null;
  metrics?: Metrics | null;
  windowHours?: number | null;
}

export interface Asset {
  id: string;
  kind: "image" | "video";
  reference: string;
  deliveries: { at: string; note: string }[];
}

export interface ResearchBrief {
  at: string;
  beat: string;
  references: { url: string; views: number | null }[];
}

export interface Report {
  source: "manual";
  recordedAt: string;
  windowHours: number | null;
  hook: string | null;
  metrics: Metrics;
}

export interface Episode {
  id: string;
  series: string;
  title: string;
  research: string;
  briefs: ResearchBrief[];
  script: string;
  hooks: string[];
  selectedHook: string | null;
  status: (typeof stages)[number] | "published";
  publication: { url: string; recordedAt: string; hook: string | null } | null;
  assets: Asset[];
  reports: Report[];
  createdAt: string;
  updatedAt: string;
}

export interface Comparison {
  entries: (Report & {
    episodeId: string;
    title: string;
    engagementPercent: number | null;
  })[];
  viewDifference: number | null;
  nextExperiment: string;
}

export type CreatorStudioOutput =
  | { episode: Episode }
  | { episodes: Pick<Episode, "id" | "series" | "title" | "status" | "updatedAt">[] }
  | { tools: string[] }
  | { comparison: Comparison };

export interface StudioDashboard {
  ownerConfigured: boolean;
  episodes: Episode[];
  tools: string[];
  actions?: {
    apply(input: CreatorStudioInput): Promise<Episode>;
    refresh(): Promise<StudioDashboard>;
  };
}
