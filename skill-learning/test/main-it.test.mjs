import assert from "node:assert/strict";
import test from "node:test";
import { fixture, repeat } from "./fixtures.mjs";

test("Italian Main describes the proposed revision and keeps step names", async (t) => {
  const { plugin } = await fixture(t);
  const owner = { userId: "alice", locale: "it" };
  const empty = await plugin.mainSummary(owner);
  assert.equal(empty.icon, "graduation-cap");
  assert.match(empty.description, /Ripeti una procedura/);

  const data = await repeat(plugin);
  const summary = await plugin.mainSummary(owner);
  assert.deepEqual(summary.metrics[1], { label: "Da valutare", value: 1 });
  assert.equal(summary.items[0].title, data.skills[0].steps.join(" → "));
  assert.equal(summary.items[0].detail, "Valuta la versione 1");

  const original = await plugin.mainSummary({ userId: owner.userId });
  assert.equal(original.items[0].detail, "Review v1");
  assert.equal("icon" in original, false);
});
