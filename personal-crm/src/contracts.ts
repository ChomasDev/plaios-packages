import type { Database, EventBus } from "@plaios/core/domain";

export interface PersonalCrmOptions {
  database: Database;
  ownerId?: string;
  events?: EventBus;
}

export const actions = [
  "list", "search", "show", "priorities", "create", "update",
  "interact", "follow_up", "snooze", "complete",
] as const;

export interface PersonalCrmInput {
  action: (typeof actions)[number];
  contactId?: string | null;
  name?: string | null;
  relationshipContext?: string | null;
  query?: string | null;
  note?: string | null;
  occurredAt?: string | null;
  dueAt?: string | null;
  responsible?: "me" | "contact" | null;
  followUpId?: string | null;
}

export interface FollowUp {
  id: string;
  note: string;
  responsible: "me" | "contact";
  createdAt: string;
  dueAt: string;
  postponements: { at: string; from: string; to: string }[];
  completedAt: string | null;
  outcome: string | null;
}

export interface Contact {
  id: string;
  name: string;
  context: string;
  createdAt: string;
  updatedAt: string;
  interactions: { note: string; occurredAt: string }[];
  followUps: FollowUp[];
}

export interface Priority {
  contactId: string;
  name: string;
  followUpId: string;
  note: string;
  responsible: FollowUp["responsible"];
  dueAt: string;
  overdue: boolean;
}

export type PersonalCrmOutput =
  | { contact: Contact }
  | { contacts: Pick<Contact, "id" | "name" | "context" | "updatedAt">[] }
  | { priorities: Priority[] };

export interface CrmDashboard {
  ownerConfigured: boolean;
  contacts: Contact[];
  priorities: Priority[];
  actions?: {
    apply(input: PersonalCrmInput): Promise<Contact>;
    refresh(): Promise<CrmDashboard>;
  };
}
