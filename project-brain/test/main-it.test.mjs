import assert from "node:assert/strict";
import test from "node:test";
import { ProjectBrain } from "../dist/src/index.js";

test("Italian Main keeps project names and inflects facts and decisions", async () => {
  const owner = { userId: "alice", locale: "it" };
  const entries = [];
  const brain = new ProjectBrain({
    ownerId: owner.userId,
    database: { async init() {}, async get() { return entries; } },
  });

  const empty = await brain.mainSummary(owner);
  assert.equal(empty.icon, "notebook");
  assert.match(empty.description, /Salva la prima decisione/);

  const note = { project: "Blue Moon", createdAt: new Date(), text: "Private decision" };
  entries.push({ ...note, kind: "decision" }, { ...note, kind: "fact" });
  const summary = await brain.mainSummary(owner);
  assert.deepEqual(summary.metrics[1], { label: "Decisioni", value: 1 });
  assert.equal(summary.items[0].title, "Blue Moon");
  assert.equal(summary.items[0].detail, "1 fatto · 1 decisione");
  assert.doesNotMatch(JSON.stringify(summary), /Private decision/);

  const original = await brain.mainSummary({ userId: owner.userId });
  assert.equal(original.items[0].detail, "1 facts · 1 decisions");
  assert.equal("description" in original, false);
  assert.equal("icon" in original, false);
});
