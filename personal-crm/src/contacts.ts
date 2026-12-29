import { randomUUID } from "node:crypto";
import { actions, type Contact, type PersonalCrmInput } from "./contracts.js";
import { filterContacts } from "./view.js";

export class CrmError extends Error {
  constructor(message: string, readonly code = "VALIDATION_ERROR") {
    super(message);
  }
}

const allowed: Record<PersonalCrmInput["action"], readonly string[]> = {
  list: [],
  search: ["query"],
  priorities: [],
  show: ["contactId"],
  create: ["name", "relationshipContext"],
  update: ["contactId", "name", "relationshipContext"],
  interact: ["contactId", "note", "occurredAt"],
  follow_up: ["contactId", "note", "dueAt", "responsible"],
  snooze: ["contactId", "followUpId", "dueAt"],
  complete: ["contactId", "followUpId", "note"],
};

const fields = new Set(["action", ...Object.values(allowed).flat()]);

export function validate(input: PersonalCrmInput) {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || !actions.includes(input.action)) {
    throw new CrmError("Choose a supported CRM action.");
  }

  const permitted = allowed[input.action];
  for (const [key, value] of Object.entries(input)) {
    if (!fields.has(key) || (key !== "action" && value != null && !permitted.includes(key))) {
      throw new CrmError("Use only the fields for this action. Leave unused fields null.");
    }
  }

  if (permitted.includes("contactId")) text(input.contactId, "Contact ID", 80);

  if (permitted.includes("followUpId")) text(input.followUpId, "Follow-up ID", 80);
}

function text(value: unknown, label: string, maxLength: number, allowEmpty = false): string {
  if (typeof value !== "string" || value.includes("\0") || value.length > maxLength) {
    throw new CrmError(`${label} must be text of at most ${maxLength} characters.`);
  }

  const cleaned = value.normalize("NFC").trim();
  if (!cleaned && !allowEmpty) {
    throw new CrmError(`${label} cannot be empty.`);
  }

  return cleaned;
}

function time(value: unknown): string {
  const pattern = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
  const match = typeof value === "string" && pattern.exec(value);

  if (!match || !Number.isFinite(Date.parse(match[0])) || new Date(match[1]).toISOString().slice(0, 10) !== match[1]) {
    throw new CrmError("Use a valid ISO date and time with a UTC offset or Z.");
  }

  return new Date(match[0]).toISOString();
}

export function search(contacts: Contact[], query: unknown) {
  const needle = text(query, "Search text", 200);

  return filterContacts(contacts, needle);
}

export function change(input: PersonalCrmInput, current?: Contact) {
  const now = new Date().toISOString();
  const contact: Contact = current ? structuredClone(current) : {
    id: randomUUID(),
    name: "",
    context: "",
    createdAt: now,
    updatedAt: now,
    interactions: [],
    followUps: [],
  };
  contact.updatedAt = now;

  switch (input.action) {
    case "create":
    case "update": {
      if (input.action === "update" && input.name == null && input.relationshipContext == null) {
        throw new CrmError("Supply a name or context to update.");
      }

      if (input.action === "create" || input.name != null) {
        contact.name = text(input.name, "Name", 120);
      }

      if (input.relationshipContext != null) contact.context = text(input.relationshipContext, "Context", 4_000, true);

      const type = input.action === "create" ? "crm.contact.created" : "crm.contact.updated";

      return { contact, type, correlationId: contact.id };
    }
    case "interact": {
      const occurredAt = input.occurredAt == null ? now : time(input.occurredAt);
      if (occurredAt > now) {
        throw new CrmError("Only log interactions that have already happened.");
      }

      contact.interactions.unshift({ note: text(input.note, "Interaction", 4_000), occurredAt });
      contact.interactions.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

      return { contact, type: "crm.interaction.logged", correlationId: contact.id };
    }
    case "follow_up": {
      const responsible = input.responsible ?? "me";
      if (responsible !== "me" && responsible !== "contact") {
        throw new CrmError("Choose who is responsible for this follow-up.");
      }

      const id = randomUUID();
      contact.followUps.push({
        id,
        note: text(input.note, "Commitment", 1_000),
        responsible,
        createdAt: now,
        dueAt: time(input.dueAt),
        postponements: [],
        completedAt: null,
        outcome: null,
      });

      return { contact, type: "crm.follow_up.created", correlationId: id };
    }
    case "snooze":
    case "complete": {
      const item = contact.followUps.find(({ id }) => id === input.followUpId);
      if (!item) {
        throw new CrmError("Follow-up not found on this contact.", "FOLLOW_UP_NOT_FOUND");
      }

      if (item.completedAt) {
        throw new CrmError("This follow-up is already complete.", "FOLLOW_UP_CLOSED");
      }

      if (input.action === "complete") {
        item.completedAt = now;
        item.outcome = input.note == null ? null : text(input.note, "Outcome", 1_000);

        return { contact, type: "crm.follow_up.completed", correlationId: item.id };
      }

      const dueAt = time(input.dueAt);
      if (dueAt <= now || dueAt <= item.dueAt) {
        throw new CrmError("Choose a future time later than the current deadline.");
      }

      item.postponements.push({ at: now, from: item.dueAt, to: dueAt });
      item.dueAt = dueAt;

      return { contact, type: "crm.follow_up.snoozed", correlationId: item.id };
    }
    default:
      throw new CrmError("Choose a contact edit.");
  }
}
