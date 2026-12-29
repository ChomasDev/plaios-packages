import assert from "node:assert/strict";
import test from "node:test";
import { AgentBudgetCapability } from "@plaios/agent-budget";

test("Italian Main formats costs and translates alerts while keeping their IDs", async (t) => {
  const owner = { userId: "alice", locale: "it" };
  const rows = [];
  const settings = {
    rates: [{ model: "test", inputPerMillion: 2, outputPerMillion: 4 }],
    monthlyTokens: 100,
    monthlyUsd: 0.001,
  };
  const budget = new AgentBudgetCapability({
    ownerId: owner.userId,
    database: {
      async init() {},
      async get(table) { return table === "settings" ? { settings } : rows; },
    },
    events: { subscribe: () => () => {} },
  });
  t.after(() => budget.close());

  const empty = await budget.mainSummary(owner);
  assert.equal(empty.icon, "wallet");
  assert.match(empty.description, /Avvia una conversazione/);
  assert.equal(empty.metrics[2].value, "Non disponibile");

  rows.push({
    at: new Date().toISOString(),
    metrics: {
      type: "turn.completed",
      model: "test",
      inputTokens: 1000,
      outputTokens: 250,
      estimatedTokens: false,
      modelCalls: 1,
      toolCalls: 0,
      durationMs: 100,
      ok: true,
      channel: "web",
    },
  });
  const summary = await budget.mainSummary(owner);
  assert.equal(summary.status, "attention");
  assert.deepEqual(summary.metrics[2], { label: "Costo stimato", value: "0,003 USD" });
  assert.match(summary.items[0].title, /Soglia mensile di token/);
  assert.match(summary.items[1].title, /Soglia di spesa/);

  const original = await budget.mainSummary({ userId: owner.userId });
  assert.deepEqual(original.metrics[3], { label: "Estimated USD", value: "$0.003" });
  assert.deepEqual(summary.items.map(({ id }) => id), original.items.map(({ id }) => id));
  assert.equal("icon" in original, false);
  assert.deepEqual(await budget.mainSummary({ ...owner, locale: "en" }), original);
});
