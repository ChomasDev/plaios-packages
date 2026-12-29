import assert from "node:assert/strict";
import test from "node:test";
import { PersonalCrmCapability } from "@plaios/personal-crm";

test("Italian Main preserves contact names and due dates", async () => {
  const owner = { userId: "alice", locale: "it" };
  const rows = [];
  const crm = new PersonalCrmCapability({
    ownerId: owner.userId,
    database: { async init() {}, async get() { return rows; } },
  });

  const empty = await crm.mainSummary(owner);
  assert.equal(empty.icon, "contact");
  assert.match(empty.description, /Aggiungi un contatto/);

  const dueAt = new Date(Date.now() - 60_000).toISOString();
  const followUps = [{ id: "1", dueAt, note: "Private note" }];
  rows.push({ contact: { name: "June Brown", followUps } });

  const summary = await crm.mainSummary(owner);
  assert.equal(summary.status, "attention");
  assert.deepEqual(summary.metrics[1], { label: "In ritardo", value: 1 });
  assert.deepEqual(summary.items[0], {
    id: "1",
    title: "June Brown",
    detail: dueAt,
    time: { at: dueAt, label: "In ritardo dal" },
    status: "In ritardo",
  });

  const original = await crm.mainSummary({ userId: owner.userId });
  assert.equal(original.items[0].status, "Overdue");
  assert.equal("icon" in original, false);
});
