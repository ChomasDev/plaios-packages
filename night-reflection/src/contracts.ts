import type { CapabilityManifest, Database, EventBus, Memory } from "@plaios/core/domain";

export interface NightReflectionOptions {
  database: Database;
  memory: Memory;
  ownerId?: string;
  events?: EventBus;
}

export interface ReflectionInput {
  action: "run" | "status";
}

export type FindingKind = "duplicate" | "contradiction" | "consolidation" | "procedure";

export interface Evidence {
  ref: string;
  date: string;
  text: string;
}

export interface Finding {
  id: string;
  kind: FindingKind;
  evidence: Evidence[];
  proposal: string;
}

export function confirmedFact(text: string): string {
  return "The owner confirmed “" + text + "” as the current fact.";
}

export interface ReflectionStatus {
  schedule: { enabled: boolean; time: string };
  lastRun: { at: string; trigger: "manual" | "scheduled"; scanned: number } | null;
  counts: Record<FindingKind, number>;
  pending: number;
  lastError?: string;
}

export interface ReflectionData extends ReflectionStatus {
  configured: boolean;
  listening: boolean;
  findings: Finding[];
  reviewed: { id: string; kind: FindingKind; decision: "applied" | "dismissed"; at: string }[];
  actions?: {
    refresh(): Promise<ReflectionData>;
    run(): Promise<ReflectionData>;
    schedule(enabled: boolean, time: string): Promise<ReflectionData>;
    apply(id: string, selectedRef?: string): Promise<ReflectionData>;
    dismiss(id: string): Promise<ReflectionData>;
  };
}

export const manifest: CapabilityManifest = {
  id: "reflection.manage",
  name: "manage_reflection",
  version: "1.0.0",
  description: "Run a local review of this user's memories, or return the last review status and counts. Only the owner UI can schedule reviews or save changes.",
  permissions: ["memory.read", "reflection.read", "reflection.write"],
  tags: ["memory", "reflection", "consolidation", "review"],
  inputSchema: {
    type: "object",
    properties: { action: { type: "string", enum: ["run", "status"] } },
    required: ["action"],
    additionalProperties: false,
  },
};
