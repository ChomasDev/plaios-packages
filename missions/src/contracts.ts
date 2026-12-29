import type {
  CapabilityCatalog,
  Database,
  EventBus,
} from "@plaios/core/domain";

export interface MissionOptions {
  database: Database;
  capabilityDiscovery: CapabilityCatalog;
  events?: EventBus;
  ownerId?: string;
  outputChannel?: string;
  allowedCalls?: string;
  maxAttempts?: number;
  retrySeconds?: number;
  timeoutSeconds?: number;
}

export interface MissionStep {
  title: string;
  capabilityId: string;
  inputJson: string;
  /** Own property path within CapabilityResult.data, such as open.length. */
  path: string;
  equals: string | number | boolean;
}

export interface EventCondition {
  type: string;
  source: string;
  correlationId: string;
}

export interface MissionPlan {
  goal: string;
  steps: MissionStep[];
  deadline?: string | null;
  dependsOn?: string[] | null;
  waitFor?: EventCondition | null;
}

export type Control = "pause" | "resume" | "cancel";

export interface MissionInput {
  action: "create" | "list" | "get" | Control;
  id?: string | null;
  goal?: string | null;
  deadline?: string | null;
  steps?: MissionStep[] | null;
  dependsOn?: string[] | null;
  waitFor?: EventCondition | null;
}

export type MissionStatus =
  | "queued" | "waiting" | "running" | "retrying" | "approval" | "paused"
  | "verified" | "failed" | "uncertain" | "expired" | "cancelled";

export interface Checkpoint extends Omit<MissionStep, "inputJson"> {
  action?: string;
  attempts: number;
  verifiedAt?: string;
  observed?: number | boolean;
}

export interface MissionView {
  id: string;
  goal: string;
  status: MissionStatus;
  createdAt: string;
  updatedAt: string;
  deadline: string;
  steps: Checkpoint[];
  dependsOn: string[];
  waitFor?: EventCondition;
  eventReceivedAt?: string;
  nextAttemptAt?: string;
  approvalId?: string;
  detail: string;
}

export interface MissionOutput {
  mission: MissionView | null;
  missions: MissionView[];
}

export interface Operation {
  capabilityId: string;
  action?: string;
  retrySafe: boolean;
  fields: string[];
}

export interface Dashboard {
  listening: boolean;
  ownerConfigured: boolean;
  eventsEnabled: boolean;
  outputChannel: string;
  operations: Operation[];
  missions: MissionView[];
  actions?: {
    create(plan: MissionPlan): Promise<MissionView>;
    control(action: Control, id: string): Promise<MissionView>;
  };
  queries?: {
    refresh(): Promise<MissionView[]>;
  };
}
