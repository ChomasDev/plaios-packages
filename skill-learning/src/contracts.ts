import type { CapabilityManifest, Database, EventBus } from "@plaios/core/domain";

export interface SkillLearningOptions {
  database: Database;
  ownerId?: string;
  events?: EventBus;
}

const actions = ["list", "suggestions", "show", "pause", "dismiss"] as const;

export interface SkillsInput {
  action: typeof actions[number];
  id: string | null;
  revision: number | null;
}

export interface SkillSummary {
  id: string;
  steps: string[];
  active: number | null;
  pending: number | null;
  observed: number;
  successful: number;
  successRate: number | null;
  meanDurationMs: number | null;
  lastFailure?: "timeout" | "cancelled" | "denied" | "other";
}

export interface SkillRevision {
  version: number;
  reason: "repetition" | "correction";
  instructions: string[];
  createdAt: string;
  approvedAt?: string;
  dismissedAt?: string;
  supersededAt?: string;
  attempts: number;
  successes: number;
  helpful: number;
  unhelpful: number;
}

export interface ReviewedSkill extends SkillSummary {
  revisions: SkillRevision[];
}

export interface SkillsData {
  configured: boolean;
  skills: ReviewedSkill[];
  actions?: {
    refresh(): Promise<SkillsData>;
    approve(id: string, version: number): Promise<SkillsData>;
    dismiss(id: string, version: number): Promise<SkillsData>;
    pause(id: string, version: number): Promise<SkillsData>;
    rollback(id: string, version: number, current: number): Promise<SkillsData>;
    feedback(id: string, version: number, helpful: boolean): Promise<SkillsData>;
  };
}

export const manifest: CapabilityManifest = {
  id: "skills.manage",
  name: "manage_skills",
  version: "1.0.0",
  description: "Inspect skills and suggestions, pause a skill or dismiss a suggestion. Activation requires owner review in Skill Learning.",
  permissions: ["skills.read", "skills.write"],
  tags: ["skills", "procedures", "suggestions", "feedback"],
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: actions },
      id: { type: ["string", "null"], description: "Skill ID from list or suggestions." },
      revision: {
        type: ["integer", "null"],
        minimum: 1,
        description: "Active version to pause or pending version to dismiss.",
      },
    },
    required: ["action", "id", "revision"],
    additionalProperties: false,
  },
};

export function validInput(input: SkillsInput): boolean {
  if (!input || !actions.includes(input.action) || Object.keys(input).length !== 3) return false;

  if (!["action", "id", "revision"].every((key) => Object.hasOwn(input, key))) return false;

  if (input.action === "list" || input.action === "suggestions") {
    return input.id === null && input.revision === null;
  }

  if (typeof input.id !== "string" || !input.id) return false;

  if (input.action === "show") return input.revision === null;

  return Number.isSafeInteger(input.revision) && Number(input.revision) > 0;
}
