import assert from "node:assert/strict";
import test from "node:test";
import { LocalEventBus } from "@plaios/events-local";

test("Italian Main localizes delivery counts and keeps event identifiers", async (t) => {
  const bus = new LocalEventBus({ ownerId: "alice" });
  t.after(() => bus.close());

  const owner = { userId: "alice", locale: "it" };
  const empty = await bus.mainSummary(owner);
  assert.equal(empty.title, "Eventi locali");
  assert.equal(empty.icon, "radio");
  assert.match(empty.description, /Nessun evento/);

  await bus.publish({ type: "work.started" });
  bus.subscribe("work.done", () => {});
  bus.subscribe("work.done", () => {
    throw new Error("private error");
  });
  await bus.publish({ type: "work.done" });

  const summary = await bus.mainSummary(owner);
  assert.equal(summary.items[0].title, "work.done");
  const { label, at } = summary.items[0].time;
  assert.equal(summary.items[0].detail, label + " · " + at);
  assert.ok(Number.isFinite(Date.parse(at)));
  assert.equal(summary.items[0].status, "1 consegna, 1 errore");
  assert.equal(summary.items[1].status, "Nessun destinatario");
  assert.deepEqual(summary.metrics[2], { label: "Errori", value: 1 });
  assert.deepEqual((await bus.mainSummary({ ...owner, userId: "bob" })).items, []);

  const original = await bus.mainSummary({ userId: owner.userId });
  assert.equal(original.title, "Local events");
  assert.equal(original.items[0].status, "1 delivered, 1 failed");
  assert.equal("icon" in original, false);
});
