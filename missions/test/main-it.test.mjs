import assert from "node:assert/strict";
import test from "node:test";
import { MissionControl } from "@plaios/missions";

test("Italian Main keeps mission goals and reflects the review count", async () => {
  const owner = { userId: "alice", locale: "it" };
  const active = [];
  const plugin = new MissionControl({
    ownerId: owner.userId,
    capabilityDiscovery: {},
    database: {
      async init() {},
      async get(_table, { where }) { return where.active ? [...active] : []; },
    },
  });

  const empty = await plugin.mainSummary(owner);
  assert.equal(empty.icon, "list-checks");
  assert.match(empty.description, /Crea una missione/);

  active.push({
    record: {
      id: "1",
      status: "approval",
      goal: "Review the release",
      detail: "Awaiting a decision in the approval panel.",
      steps: [],
    },
  });
  const summary = await plugin.mainSummary(owner);
  assert.equal(summary.title, "Mission Control");
  assert.equal(summary.status, "attention");
  assert.equal(summary.items[0].title, "Review the release");
  assert.match(summary.items[0].detail, /Approvazioni/);
  assert.deepEqual(summary.metrics, [
    { label: "Attive", value: 1 },
    { label: "Verificate", value: 0 },
    { label: "Da esaminare", value: 1 },
  ]);
  assert.equal((await plugin.mainSummary({ ...owner, userId: "bob" })).items, undefined);

  const original = await plugin.mainSummary({ userId: owner.userId });
  assert.equal(original.metrics[2].label, "Review");
  assert.equal(original.items[0].detail, active[0].record.detail);
  assert.equal("icon" in original, false);

  active[0].record.status = "running";
  active[0].record.detail = "Checking Review the release";
  const running = await plugin.mainSummary(owner);
  assert.equal(running.items[0].detail, "Verifica in corso · Review the release");

  active[0].record.status = "uncertain";
  active[0].record.detail = "No automatic repeat. Notification delivery could not be confirmed.";
  const uncertain = await plugin.mainSummary(owner);
  assert.match(uncertain.items[0].detail, /Esito incerto.*notifica non confermata/);
});
