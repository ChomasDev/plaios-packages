import assert from "node:assert/strict";
import test from "node:test";
import { CreatorStudioCapability } from "@plaios/creator-studio";

test("Italian Main keeps episode and series titles intact", async () => {
  const owner = { userId: "alice", locale: "it" };
  const rows = [];
  const studio = new CreatorStudioCapability({
    ownerId: owner.userId,
    database: { async init() {}, async get() { return rows; } },
  });

  const empty = await studio.mainSummary(owner);
  assert.equal(empty.icon, "clapperboard");
  assert.match(empty.description, /Crea il primo episodio/);

  rows.push({
    episode: { id: "1", title: "Ready", series: "In progress", status: "ready", reports: [] },
  });
  const summary = await studio.mainSummary(owner);
  assert.equal(summary.title, "Creator Studio");
  assert.deepEqual(summary.metrics[1], { label: "Pronti", value: 1 });
  assert.equal(summary.items[0].title, "Ready");
  assert.equal(summary.items[0].detail, "In progress");

  const original = await studio.mainSummary({ userId: owner.userId });
  assert.equal("icon" in original, false);
  assert.equal(original.metrics[1].label, "Ready");
  assert.deepEqual(await studio.mainSummary({ ...owner, locale: "it-IT" }), original);
});
