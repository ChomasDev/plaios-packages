import assert from "node:assert/strict";
import test from "node:test";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { ApprovalCenter } from "../dist/src/index.js";

test("Italian Main shows pending approvals only to the owner", async (t) => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());

  const owner = { userId: "alice", locale: "it" };
  const center = new ApprovalCenter({ ownerId: owner.userId, database: provider.scope("approvals") });
  const empty = await center.mainSummary(owner);
  assert.equal(empty.title, "Approvazioni");
  assert.equal(empty.icon, "shield-check");
  assert.match(empty.description, /Nessuna richiesta/);

  await center.authorize({
    manifest: { id: "reports.send", execution: { requiresApproval: true } },
    input: { text: "private input" },
    context: owner,
  });
  const summary = await center.mainSummary(owner);
  assert.equal(summary.status, "attention");
  assert.deepEqual(summary.metrics, [{ label: "In attesa", value: 1 }]);
  assert.equal(summary.items[0].title, "reports.send");
  const [request] = (await center.microfrontendData()).pending;
  assert.deepEqual(summary.items[0].time, { at: new Date(request.expiresAt).toISOString(), label: "Scade il" });
  assert.match(summary.items[0].detail, /^Scade alle \d\d:\d\d:\d\d UTC$/);
  assert.doesNotMatch(JSON.stringify(summary), /private input/);
  assert.equal((await center.mainSummary({ ...owner, userId: "bob" })).items, undefined);

  const original = await center.mainSummary({ userId: owner.userId });
  assert.equal(original.title, "Approval center");
  assert.equal(original.items[0].detail, "Tool call · 1 parameter hidden");
  assert.equal("description" in original, false);
  assert.equal("icon" in original, false);
});
