import assert from "node:assert/strict";
import test from "node:test";
import { VideoOutput } from "../dist/src/index.js";

test("Italian Main distinguishes a stopped receiver from an unpaired screen", async (t) => {
  const owner = { userId: "alice", locale: "it" };
  const rows = [];
  const output = new VideoOutput({
    ownerId: owner.userId,
    port: 0,
    database: { async init() {}, async get() { return rows; } },
  });
  t.after(() => output.close());

  const stopped = await output.mainSummary(owner);
  assert.equal(stopped.title, "Schermi");
  assert.equal(stopped.icon, "monitor");
  assert.match(stopped.description, /ricevitore.*fermo/);

  await output.open();
  assert.match((await output.mainSummary(owner)).description, /Associa uno schermo/);

  rows.push({ id: "1", binding: { channel: "web", name: "Living Room", shared: true } });
  const summary = await output.mainSummary(owner);
  assert.deepEqual(summary.metrics[0], { label: "Associati", value: 1 });
  assert.equal(summary.items[0].title, "Living Room");
  assert.equal(summary.items[0].detail, "Condiviso");
  assert.equal((await output.mainSummary({ ...owner, userId: "bob" })).items, undefined);

  const original = await output.mainSummary({ userId: owner.userId });
  assert.equal(original.title, "Paired displays");
  assert.equal(original.items[0].detail, "Shared");
  assert.equal("description" in original, false);
  assert.equal("icon" in original, false);
});
