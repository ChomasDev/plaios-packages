import type { CapabilityManifest, Database, EventBus, MainSummary, MainDirectory } from "@plaios/core/domain";

export interface DailyBriefingOptions {
  database: Database;
  main: MainDirectory;
  ownerId?: string;
  events?: EventBus;
}

export interface BriefingSettings {
  enabled: boolean;
  time: string;
  timezone: string;
  preferredOutputChannel: string | null;
  sources: string[] | null;
}

export interface Highlight {
  instanceId: string;
  title: string;
  status: NonNullable<MainSummary["status"]>;
  details: string[];
}

export interface Briefing {
  generatedAt: string;
  highlights: Highlight[];
}

export interface BriefingSnapshot {
  settings: BriefingSettings;
  latest?: Briefing;
  lastCheck?: {
    date: string;
    result: "unchanged" | "saved" | "pending" | "sent" | "failed";
  };
}

export interface BriefingData {
  configured: boolean;
  listening: boolean;
  sources: { instanceId: string; title: string }[];
  snapshot?: BriefingSnapshot;
  error?: string;
  actions?: {
    generate(): Promise<BriefingSnapshot>;
    save(settings: BriefingSettings): Promise<BriefingSnapshot>;
    refresh(): Promise<BriefingSnapshot>;
  };
}

export const manifest: CapabilityManifest = {
  id: "daily-briefing.read",
  name: "read_daily_briefing",
  version: "0.1.0",
  description: "Prepare the owner's private daily briefing with current priorities from selected Main summaries. Riepilogo giornaliero e priorità.",
  inputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
  permissions: ["daily-briefing.read"],
  tags: ["daily", "briefing", "summary", "priorities", "riepilogo", "giornata", "priorità"],
  examples: [{ request: "Quali sono le priorità di oggi?", arguments: {} }],
};
