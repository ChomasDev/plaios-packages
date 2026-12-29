import assert from "node:assert/strict";
import test from "node:test";
import { call, fixture } from "./fixtures.mjs";

test("Italian Main names pending findings without exposing memories", async (t) => {
  const { plugin, queries } = await fixture(t);
  const owner = { userId: "alice", locale: "it" };
  const empty = await plugin.mainSummary(owner);
  assert.equal(empty.icon, "moon");
  assert.match(empty.description, /Avvia la prima revisione/);
  assert.equal(queries.length, 0);

  await call(plugin, "run");
  const summary = await plugin.mainSummary(owner);
  assert.deepEqual(summary.metrics[0], { label: "Da valutare", value: 4 });
  assert.equal(summary.items[0].title, "Possibili duplicati");
  assert.equal(summary.items[0].detail, "1 in attesa");
  assert.doesNotMatch(JSON.stringify(summary), /Rome|Marta/);
  assert.equal(queries.length, 1);

  const original = await plugin.mainSummary({ userId: owner.userId });
  assert.equal(original.items[0].title, "duplicate");
  assert.equal("icon" in original, false);
});
