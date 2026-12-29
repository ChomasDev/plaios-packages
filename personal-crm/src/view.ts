import type { Contact, Priority } from "./contracts.js";

const week = 7 * 24 * 60 * 60 * 1_000;

export function filterContacts(contacts: Contact[], query: string) {
  const needle = query.normalize("NFC").trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(needle);

  return contacts.filter((contact) =>
    matches(contact.name) || matches(contact.context)
    || contact.interactions.some(({ note }) => matches(note))
    || contact.followUps.some(({ note, outcome }) => matches(note) || (outcome && matches(outcome))));
}

export function priorities(contacts: Contact[]): Priority[] {
  const now = Date.now();
  const result: Priority[] = [];

  for (const contact of contacts) {
    for (const followUp of contact.followUps) {
      const due = Date.parse(followUp.dueAt);
      if (followUp.completedAt || due > now + week) continue;

      result.push({
        contactId: contact.id,
        name: contact.name,
        followUpId: followUp.id,
        note: followUp.note,
        responsible: followUp.responsible,
        dueAt: followUp.dueAt,
        overdue: due < now,
      });
    }
  }

  return result.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}
