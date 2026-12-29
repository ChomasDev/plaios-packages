import assert from "node:assert/strict";
import test from "node:test";
import { GitHubGuardian } from "../dist/src/index.js";

test("Italian Main reports local workflow results without requesting GitHub", async () => {
  const owner = { userId: "alice", locale: "it" };
  const state = { watches: [], retryAt: 0 };
  const guardian = new GitHubGuardian({
    ownerId: owner.userId,
    database: { async init() {}, async get() { return state; } },
    fetch: () => assert.fail("Main must not call GitHub"),
  });

  const empty = await guardian.mainSummary(owner);
  assert.equal(empty.icon, "git-branch");
  assert.match(empty.description, /Aggiungi un repository/);

  const watch = {
    id: "check",
    repository: "team/Ready",
    workflow: "Build.yml",
    branch: "main",
    intervalMinutes: 15,
    checkedAt: null,
    runs: [],
  };
  state.watches.push(watch);
  assert.match((await guardian.mainSummary(owner)).items[0].detail, /Primo controllo/);

  watch.checkedAt = Date.now();
  watch.runs.push({ conclusion: "failure" });
  const summary = await guardian.mainSummary(owner);
  assert.deepEqual(summary.metrics[1], { label: "Programmati", value: 1 });
  assert.equal(summary.items[0].title, "team/Ready · Build.yml · main");
  assert.equal(summary.items[0].detail, "1 workflow non riuscito");

  const original = await guardian.mainSummary({ userId: owner.userId });
  assert.equal(original.items[0].detail, "1 failing workflow");
  assert.equal("icon" in original, false);
  assert.equal(Object.hasOwn(original, "description"), true);
  assert.equal(original.description, undefined);

  state.retryAt = Date.now() + 60_000;
  assert.match((await guardian.mainSummary(owner)).description, /Controlli sospesi.*UTC/);
});
