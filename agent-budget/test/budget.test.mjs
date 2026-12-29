import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { AgentBudgetCapability } from "@plaios/agent-budget";
import BudgetPage from "@plaios/agent-budget/web/action";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const owner = { userId: "alice" };
const now = "2026-07-05T12:00:00.000Z";
const turn = {
  ok: true,
  channel: "web",
  durationMs: 1200,
  firstTokenMs: 450,
  contextMs: 15,
  routeMs: 85,
  model: "vendor/fast:small",
  modelTier: "system2",
  modelCalls: 2,
  toolCalls: 1,
  inputTokens: 1000,
  outputTokens: 250,
  estimatedTokens: false,
};
const rates = [{ model: turn.model, inputPerMillion: 2, outputPerMillion: 4 }];
const settings = { rates, monthlyTokens: 2500, monthlyUsd: 0.006 };
const detailed = {
  ...turn,
  model: "multiple",
  modelCalls: 3,
  modelUsage: [
    { model: turn.model, calls: 1, inputTokens: 400, outputTokens: 100, estimated: false, incomplete: false },
    { model: "large", calls: 1, inputTokens: 100, outputTokens: 50, estimated: true, incomplete: false },
    { model: turn.model, calls: 1, inputTokens: 500, outputTokens: 100, estimated: false, incomplete: false },
  ],
  estimatedTokens: true,
};
const allRates = {
  rates: [...rates, { model: "large", inputPerMillion: 10, outputPerMillion: 20 }],
  monthlyTokens: 1250,
  monthlyUsd: 0.0046,
};

function bus() {
  const handlers = new Map();
  let nextId = 0;

  return {
    handlers,
    subscribe(type, handler) {
      handlers.set(type, handler);
      return () => handlers.delete(type);
    },
    async publish({ type = "turn.completed", data = turn, ...fields } = {}) {
      await handlers.get(type)?.({
        type,
        data,
        id: "event-" + ++nextId,
        at: now,
        source: "runtime",
        ...owner,
        ...fields,
      });
    },
  };
}

function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const database = provider.scope("action-agent-budget");
  const events = bus();
  const plugin = new AgentBudgetCapability({ database, events, ownerId: "alice", ...options });

  t.after(async () => {
    await plugin.close();
    await provider.close();
  });

  return { plugin, database, events };
}

async function read(plugin, period = "month", context = owner) {
  const result = await plugin.execute({ period }, context);
  assert.equal(result.success, true, JSON.stringify(result.error));

  return result.data;
}

test("subscribes in the constructor, deduplicates events, retains only metric fields and closes", async (t) => {
  const { plugin, database, events } = fixture(t);
  assert.deepEqual([...events.handlers.keys()].sort(), [
    "capability.completed", "capability.failed", "turn.completed",
  ]);

  const event = {
    id: "secret-id",
    source: "secret-source",
    correlationId: "secret-correlation",
    data: { ...turn, text: "secret-prompt", apiKey: "secret-key", result: { payload: "secret-answer" } },
  };
  await Promise.all([events.publish(event), events.publish(event)]);
  await events.publish({ userId: undefined });
  await events.publish({ data: { ...turn, inputTokens: -1 } });
  await events.publish({ data: { ...turn, durationMs: Infinity } });
  await events.publish({ data: { ...turn, channel: "secret-prompt with spaces" } });
  await events.publish({ data: { ...turn, model: "sk-proj-abcdefghijkl123456789" } });
  await events.publish({ at: "not-a-date" });

  const report = await read(plugin);
  assert.equal(report.totals.turns, 1);
  assert.equal(report.totals.inputTokens, 1000);
  assert.equal(report.totals.outputTokens, 250);
  assert.equal(report.totals.modelCalls, 2);
  assert.equal(report.totals.toolCalls, 1);
  assert.equal(report.totals.estimatedCostUsd, null);
  assert.equal(report.totals.unpricedTurns, 1);
  assert.deepEqual(report.channels, [{ channel: "web", turns: 1 }]);
  assert.equal(report.models[0].modelTier, "system2");
  assert.doesNotMatch(JSON.stringify(await database.get("usage")), /secret-|sk-proj-|alice/);

  await plugin.close();
  await plugin.close();
  assert.equal(events.handlers.size, 0);
  await events.publish();
  assert.equal((await read(plugin)).totals.turns, 1);
});

test("handles reported, estimated, partial and unpriced usage without assuming zero cost", async (t) => {
  const { plugin, events } = fixture(t);
  await events.publish();
  await events.publish({ data: { ...turn, ok: false, estimatedTokens: true, firstTokenMs: undefined } });
  await events.publish({ data: { ...turn, inputTokens: undefined, outputTokens: undefined } });
  await events.publish({ data: { ...turn, model: "unlisted", durationMs: 0, firstTokenMs: 0 } });

  const dashboard = await plugin.microfrontendData();
  assert.deepEqual(dashboard.dashboard.settings.rates, []);
  const { report } = await dashboard.actions.save(settings, "month");
  assert.equal(report.totals.turns, 4);
  assert.equal(report.totals.failedTurns, 1);
  assert.equal(report.totals.estimatedTurns, 1);
  assert.equal(report.totals.incompleteTurns, 1);
  assert.equal(report.totals.unpricedTurns, 2);
  assert.equal(report.totals.estimatedCostUsd, 0.006);
  assert.equal(report.month.tokens, 3750);
  assert.equal(report.month.alerts.length, 2);
  assert.equal(report.latency.durationMs, 900);
  assert.equal(report.latency.firstTokenMs, 300);
  assert.equal(report.latency.contextMs, 15);
  assert.equal(report.latency.routeMs, 85);
  assert.equal(report.models.find((m) => m.model === "unlisted").estimatedCostUsd, null);
  assert.equal((await plugin.mainSummary(owner)).status, "attention");

  const free = { ...settings, rates: [{ ...rates[0], inputPerMillion: 0, outputPerMillion: 0 }] };
  assert.equal((await dashboard.actions.save(free, "today")).report.totals.estimatedCostUsd, 0);
  assert.equal((await read(plugin)).month.alerts.length, 1);
});

test("prices mixed models once, keeps per-model coverage and discards nested content", async (t) => {
  const { plugin, events, database } = fixture(t);
  const data = structuredClone(detailed);
  data.model = turn.model; // A stale top-level label must never determine the mixed price.
  data.modelUsage[0].prompt = "secret-prompt";
  data.modelUsage[1].metadata = { token: "secret-key" };
  await events.publish({ data });
  const { actions } = await plugin.microfrontendData();
  const { report } = await actions.save(allRates, "today");
  assert.equal(report.models.length, 2);
  assert.equal(report.totals.turns, 1);
  assert.equal(report.totals.modelCalls, 3);
  assert.equal(report.totals.toolCalls, 1);
  assert.equal(report.totals.inputTokens, 1000);
  assert.equal(report.totals.outputTokens, 250);
  assert.equal(report.totals.estimatedCostUsd, 0.0046);
  assert.equal(report.totals.estimatedTurns, 1);
  assert.equal(report.history[0].estimatedCostUsd, 0.0046);
  assert.equal(report.month.estimatedCostUsd, 0.0046);
  assert.equal(report.month.alerts.length, 2);
  const small = report.models.find((row) => row.model === turn.model);
  const large = report.models.find((row) => row.model === "large");
  assert.equal(small.modelTier, null);
  assert.equal(small.turns, 1);
  assert.equal(small.modelCalls, 2);
  assert.equal(small.inputTokens, 900);
  assert.equal(small.outputTokens, 200);
  assert.equal(small.estimatedTurns, 0);
  assert.equal(small.estimatedCostUsd, 0.0026);
  assert.equal(large.estimatedTurns, 1);
  assert.equal(large.estimatedCostUsd, 0.002);
  assert.equal(large.toolCalls + small.toolCalls, 0);
  const [stored] = await database.get("usage");
  assert.equal(stored.metrics.modelUsage.length, 2);
  assert.doesNotMatch(JSON.stringify(stored), /secret-|prompt|metadata/);
});

test("a turn with a model of unknown price counts what is known and stays marked as partial", async (t) => {
  const { plugin, events } = fixture(t);
  await events.publish({ data: detailed });
  const { actions } = await plugin.microfrontendData();
  const { report } = await actions.save(settings, "month");
  assert.equal(report.totals.estimatedCostUsd, 0.0026);
  assert.equal(report.totals.incompleteTurns, 0);
  assert.equal(report.totals.unpricedTurns, 1);
  assert.equal(report.models.find((m) => m.model === turn.model).estimatedCostUsd, 0.0026);
  assert.equal(report.models.find((m) => m.model === "large").estimatedCostUsd, null);
  assert.equal(report.month.estimatedCostUsd, 0.0026);

  const partial = structuredClone(detailed);
  partial.modelUsage[0].incomplete = true;
  await events.publish({ data: partial });
  await events.publish({ data: {
    ...turn, modelCalls: 3, model: "multiple", estimatedTokens: true, modelUsage: [
      { model: turn.model, calls: 2, inputTokens: 1000, outputTokens: 250, estimated: false, incomplete: false },
      { model: "large", calls: 1, estimated: true, incomplete: true },
    ],
  } });
  const all = (await actions.save(allRates, "month")).report;
  assert.equal(all.totals.estimatedCostUsd, 0.0096);
  assert.equal(all.totals.unpricedTurns, 2);
  assert.equal(all.totals.incompleteTurns, 2);
  assert.equal(all.totals.inputTokens, 3000);
  assert.equal(all.models.find((m) => m.model === turn.model).estimatedCostUsd, 0.0056);
  assert.equal(all.models.find((m) => m.model === "large").incompleteTurns, 1);
  const page = renderToStaticMarkup(createElement(BudgetPage, {
    component: { kind: "action", instanceId: "action:agent-budget" },
    data: await plugin.microfrontendData(),
  }));
  assert.match(page, /più modelli/);
  assert.match(page, /Conteggi incompleti/);
  assert.doesNotMatch(page, />multiple</);
});

test("the provider's price is used until the owner sets a rate, and a partial one is dropped", async (t) => {
  const { events, plugin } = fixture(t);
  const cached = { model: turn.model, calls: 1, inputTokens: 500, outputTokens: 100, costUsd: 0.0004, estimated: false, incomplete: false };
  const router = { model: "router", calls: 1, inputTokens: 500, outputTokens: 150, estimated: false, incomplete: false };
  const publish = (...modelUsage) => events.publish({ data: { ...turn, model: "multiple", modelUsage } });

  await publish(cached, router);
  assert.equal((await read(plugin)).totals.estimatedCostUsd, 0.0004);
  const partial = await plugin.homeOverview(owner);
  assert.equal(partial.title, "Costi");
  assert.match(partial.value, /^almeno 0,00/);
  assert.match(partial.detail, /listino, oggi/);
  assert.equal(partial.trend.length, 30);
  assert.equal(partial.trend.at(-1).value, 0.0004);
  assert.match(partial.trend.at(-1).text, /^5 luglio, .*1 richiesta$/);
  assert.equal(await plugin.homeOverview({ userId: "" }), undefined);

  const { actions } = await plugin.microfrontendData();
  assert.equal((await actions.save(settings, "today")).report.totals.estimatedCostUsd, 0.0014);

  await actions.save({ ...settings, rates: [] }, "today");
  await publish(cached, { ...cached, inputTokens: 500, outputTokens: 150, costUsd: undefined });
  assert.equal((await read(plugin)).totals.estimatedCostUsd, 0.0004);
});

test("a model that got its price only later still makes the figure a lower bound", async (t) => {
  const { events, plugin } = fixture(t);
  const row = { model: turn.model, calls: 1, inputTokens: 1000, outputTokens: 250, estimated: false, incomplete: false };
  const publish = (costUsd) => events.publish({ data: { ...turn, modelCalls: 1, modelUsage: [{ ...row, costUsd }] } });

  await publish(1.5);
  assert.match((await plugin.homeOverview(owner)).value, /^1,50/);

  await publish(undefined);
  assert.match((await plugin.homeOverview(owner)).value, /^almeno 1,50/);
  assert.equal((await read(plugin)).totals.unpricedTokens, 1250);
});

test("malformed breakdowns preserve counters but cannot be billed at a stale top-level rate", async (t) => {
  const { events, plugin, database } = fixture(t);
  const entry = { model: turn.model, calls: 2, inputTokens: 1000, outputTokens: 250, estimated: false, incomplete: false };
  const invalid = [
    null, [], {}, [null], [entry, entry], [{ ...entry, inputTokens: 999 }],
    [{ ...entry, calls: 1 }], [{ ...entry, outputTokens: -1 }], [{ ...entry, estimated: "secret-value" }],
    [{ ...entry, model: "sk-secret-value" }], [{ ...entry, model: "secret prompt" }],
    Array.from({ length: 65 }, () => entry),
  ];
  for (const modelUsage of invalid) await events.publish({ data: { ...turn, modelUsage } });

  const { actions } = await plugin.microfrontendData();
  const { report } = await actions.save(settings, "month");
  assert.equal(report.totals.turns, invalid.length);
  assert.equal(report.totals.inputTokens, invalid.length * 1000);
  assert.equal(report.totals.unpricedTurns, invalid.length);
  assert.equal(report.totals.estimatedCostUsd, null);
  assert.deepEqual(report.models, []);
  assert.doesNotMatch(JSON.stringify(await database.get("usage")), /secret/);
});

test("legacy single-model rows and newer summaries share one model entry across tiers", async (t) => {
  const { events, plugin } = fixture(t);
  await events.publish();
  await events.publish({ data: {
    ...turn, modelTier: "economy", modelUsage: [
      { model: turn.model, calls: 2, inputTokens: 1000, outputTokens: 250, estimated: false, incomplete: false },
    ],
  } });
  const { actions } = await plugin.microfrontendData();
  const { report } = await actions.save(settings, "month");
  assert.equal(report.models.length, 1);
  assert.equal(report.models[0].modelTier, null);
  assert.equal(report.models[0].turns, 2);
  assert.equal(report.models[0].toolCalls, 2);
  assert.equal(report.models[0].modelCalls, 4);
  assert.equal(report.models[0].estimatedCostUsd, 0.006);
  assert.equal(report.totals.estimatedCostUsd, 0.006);
});

test("zero rates and zero additional calls are valid, unknown model IDs remain unpriced", async (t) => {
  const { events, plugin } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  const free = { ...allRates, rates: allRates.rates.map(({ model }) => ({
    model, inputPerMillion: 0, outputPerMillion: 0,
  })) };
  const mixed = structuredClone(detailed);
  mixed.modelUsage[1].calls = 0;
  mixed.modelCalls--;
  await events.publish({ data: mixed });
  await events.publish({ data: { ...turn, model: "unknown" } });

  const { report } = await actions.save(free, "month");
  assert.equal(report.month.estimatedCostUsd, 0);
  assert.equal(report.month.unpricedTurns, 1);
  assert.equal(report.models.find((m) => m.model === "large").modelCalls, 0);
  assert.equal(report.models.find((m) => m.model === "large").estimatedCostUsd, 0);
  assert.equal(report.models.find((m) => m.model === "unknown").estimatedCostUsd, null);
  const summary = await plugin.mainSummary({ ...owner, locale: "it" });
  assert.deepEqual(summary.metrics[2], { label: "Costo stimato parziale", value: "0 USD" });

  for (const model of ["none", "unknown", "multiple"]) {
    await assert.rejects(actions.save({ ...settings, rates: [{ ...rates[0], model }] }, "month"));
  }
});

test("uses UTC periods, daily history and plugin measurements independently of model turns", async (t) => {
  const { plugin, events } = fixture(t);
  for (const at of [
    now, "2026-07-01T00:00:00Z", "2026-06-29T00:00:00Z", "2026-06-28T23:59:59Z",
    "2026-06-05T00:00:00Z", "2026-07-06T00:00:00Z",
  ]) {
    await events.publish({ at });
  }

  const call = { capabilityId: "lists.manage", durationMs: 20, ok: true };
  await events.publish({ type: "capability.completed", data: call });
  await events.publish({ type: "capability.completed", data: { ...call, durationMs: 10, ok: false } });
  await events.publish({ type: "capability.failed", data: { ...call, durationMs: 60, ok: false } });
  await events.publish({ type: "capability.failed", data: { ...call, durationMs: NaN } });

  const report = await read(plugin);
  assert.equal(report.totals.turns, 2);
  assert.deepEqual(report.plugins, [
    { capabilityId: "lists.manage", calls: 3, failures: 2, averageMs: 30, p95Ms: 60 },
  ]);
  assert.deepEqual(report.history.map((entry) => entry.day), ["2026-07-01", "2026-07-05"]);
  assert.equal((await read(plugin, "today")).totals.turns, 1);
  assert.equal((await read(plugin, "7d")).totals.turns, 3);
  assert.equal((await read(plugin, "30d")).totals.turns, 4);
  assert.equal((await (await plugin.microfrontendData()).queries.usage("7d")).report.month.tokens, 2500);
});

test("isolates each user's history, rejects guesses and leaves anonymous dashboards disabled", async (t) => {
  const { plugin, events, database } = fixture(t);
  await events.publish();
  await events.publish({ userId: "bob", data: { ...turn, model: "bob-private" } });
  await events.publish({ userId: "bob" });

  assert.equal((await read(plugin, "month", { userId: "bob" })).totals.turns, 2);
  assert.equal((await read(plugin)).totals.turns, 1);
  assert.doesNotMatch(JSON.stringify(await plugin.microfrontendData()), /bob-private/);
  assert.equal((await plugin.mainSummary({ userId: "nobody" })).status, "idle");

  for (const ctx of [{}, { ...owner, metadata: { guest: true } }, { ...owner, signal: AbortSignal.abort() }]) {
    assert.equal((await plugin.execute({ period: "month" }, ctx)).success, false);
  }

  for (const input of [{ period: "year" }, { period: "today", userId: "bob" }, {}, null]) {
    assert.equal((await plugin.execute(input, owner)).error.code, "VALIDATION_ERROR");
  }

  const anonymous = new AgentBudgetCapability({ database, events: bus() });
  assert.deepEqual(await anonymous.microfrontendData(), { configured: false });
  await anonymous.close();
});

test("validates the bridge and thresholds before writing, even for calls outside React", async (t) => {
  const { plugin, database } = fixture(t);
  assert.throws(() => new AgentBudgetCapability({ database }), /events/);
  assert.throws(() => new AgentBudgetCapability({ events: bus() }), /database/);
  assert.throws(() => new AgentBudgetCapability({ database, events: bus(), maxEvents: -2 }), /maxEvents/);

  const { actions, queries } = await plugin.microfrontendData();
  await actions.save(settings, "month");
  await assert.rejects(queries.usage("all"));
  await assert.rejects(actions.save({ ...settings, rates: [] }, "bad-period"));

  for (const change of [
    { userId: "bob" }, { monthlyTokens: 1.5 }, { monthlyUsd: Infinity }, { monthlyUsd: -2 },
    { rates: [rates[0], rates[0]] }, { rates: [{ ...rates[0], inputPerMillion: -1 }] },
    { rates: [{ ...rates[0], model: "  " }] }, { rates: [{ ...rates[0], outputPerMillion: "1" }] },
  ]) {
    await assert.rejects(actions.save({ ...settings, ...change }, "month"));
  }

  assert.deepEqual((await plugin.microfrontendData()).dashboard.settings, settings);
  assert.deepEqual(plugin.manifest.inputSchema.required, ["period"]);
  assert.equal(plugin.manifest.inputSchema.additionalProperties, false);
  assert.match(plugin.docs(), /estimate/i);
});

test("bounds persistence per user across concurrent events and a complete SQLite restart", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const directory = await mkdtemp(join(import.meta.dirname, "budget-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "budget.sqlite");
  const events = bus();

  for (const first of [true, false]) {
    const provider = new SQLiteDatabaseProvider({ databasePath });
    const database = provider.scope("action-agent-budget");
    const plugin = new AgentBudgetCapability({ database, ownerId: "alice", events, maxEvents: 3 });

    try {
      if (first) {
        await (await plugin.microfrontendData()).actions.save(settings, "today");
        await Promise.all(Array.from({ length: 10 }, (_, index) => events.publish({
          at: new Date(Date.parse(now) - index * 1000).toISOString(),
          data: { ...turn, toolCalls: index + 1 },
        })));
        await events.publish({ userId: "bob" });
      }

      const report = await read(plugin);
      assert.equal((await database.get("usage")).length, 4);
      assert.equal(report.totals.turns, 3);
      assert.equal(report.totals.toolCalls, 6);
      assert.equal(report.totals.estimatedCostUsd, 0.009);
      assert.equal(report.atRetentionLimit, true);
    } finally {
      await plugin.close();
      await provider.close();
    }
  }
});

test("renders a live dashboard and the owner setup state without browser globals", async (t) => {
  const { plugin, events } = fixture(t);
  await events.publish();
  const component = { kind: "action", instanceId: "action:agent-budget" };
  const page = (data) => renderToStaticMarkup(createElement(BudgetPage, { component, data }));
  const html = page(await plugin.microfrontendData());
  assert.match(html, /vendor\/fast:small/);
  assert.match(html, /Non disponibile/);
  assert.match(html, /Cronologia/);
  assert.match(html, /Soglie mensili/);
  assert.match(html, /manca il prezzo di almeno un modello/i);
  assert.match(html, /5 lug 2026 UTC/);
  assert.match(html, /05\/07/);
  assert.doesNotMatch(html, /Unpriced|Monthly|Estimated cost/);
  assert.match(page({ configured: false }), /AGENT_OS_USER_ID/);
});

test("the dashboard distinguishes tiny USD costs from zero and localizes threshold warnings", async (t) => {
  const { plugin, events } = fixture(t);
  const component = { kind: "action", instanceId: "action:agent-budget" };
  const page = async () => {
    const data = await plugin.microfrontendData();

    return renderToStaticMarkup(createElement(BudgetPage, { component, data }));
  };
  const { actions } = await plugin.microfrontendData();
  const prices = { model: turn.model, inputPerMillion: 0.000001, outputPerMillion: 0 };

  assert.match(await page(), /Nessun turno registrato/);
  await events.publish({ data: { ...turn, inputTokens: 1, outputTokens: 0 } });
  await actions.save({ rates: [prices], monthlyTokens: 1, monthlyUsd: 1e-12 }, "month");

  const paid = await page();
  assert.match(paid, /0,000000000001\sUSD/);
  assert.match(paid, /Soglia mensile di token raggiunta/);
  assert.match(paid, /Soglia di spesa mensile stimata raggiunta/);
  assert.doesNotMatch(paid, /Monthly .* threshold reached/);

  await actions.save({ ...settings, rates: [{ ...prices, inputPerMillion: 0 }] }, "month");
  assert.match(await page(), /0,00\sUSD/);
});

test("many small charges trigger the alert exactly at the configured threshold", async (t) => {
  const { plugin, events } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  const options = {
    rates: [{ model: turn.model, inputPerMillion: 0.1, outputPerMillion: 0 }],
    monthlyTokens: null,
    monthlyUsd: 90,
  };
  await actions.save(options, "month");

  for (let count = 0; count < 900; count++) {
    await events.publish({ data: { ...turn, inputTokens: 1_000_000 } });
  }

  const report = await read(plugin);
  assert.equal(report.month.estimatedCostUsd, 90);
  assert.equal(report.month.alerts.length, 1);
  assert.equal(report.models[0].estimatedCostUsd, 90);
  assert.doesNotThrow(() => JSON.stringify(report));
});

test("recovers after a transient init error without exposing storage details", async (t) => {
  const { database, plugin, events } = fixture(t);
  const initialize = database.init.bind(database);
  database.init = async (structure) => {
    database.init = initialize;
    throw new Error("secret file path");
  };

  const failed = await plugin.execute({ period: "month" }, owner);
  assert.equal(failed.error.code, "BUDGET_UNAVAILABLE");
  assert.doesNotMatch(JSON.stringify(failed), /secret file/);
  await events.publish();
  assert.equal((await read(plugin)).totals.turns, 1);
});

test("removes earlier subscriptions when construction cannot finish", async (t) => {
  const { database } = fixture(t);
  const events = bus();
  const subscribe = events.subscribe;
  events.subscribe = (type, handler) => {
    if (type === "capability.failed") throw new Error("closed");
    return subscribe(type, handler);
  };

  assert.throws(() => new AgentBudgetCapability({ database, events }), /closed/);
  assert.equal(events.handlers.size, 0);
});

test("keeps TurnScope events from short or failed runs without inventing phase timings or model rates", async (t) => {
  const { plugin, events } = fixture(t);
  await events.publish({ data: {
    channel: "web",
    durationMs: 200,
    ok: false,
    modelCalls: 0,
    toolCalls: 0,
    estimatedTokens: false,
    error: "secret detail",
  } });
  await events.publish({ data: {
    channel: "web",
    durationMs: 100,
    ok: true,
    model: turn.model,
    modelCalls: 1,
    toolCalls: 0,
    inputTokens: 25,
    outputTokens: 5,
    estimatedTokens: true,
  } });
  const partial = await read(plugin);
  assert.equal(partial.totals.turns, 2);
  assert.equal(partial.totals.failedTurns, 1);
  assert.equal(partial.totals.inputTokens, 25);
  assert.equal(partial.latency.contextMs, null);
  assert.equal(partial.latency.routeMs, null);
  assert.equal(partial.models.find(({ model }) => model === turn.model).modelTier, null);
  assert.doesNotMatch(JSON.stringify(partial), /secret detail/);

  await events.publish();
  const report = await read(plugin);
  assert.equal(report.latency.durationMs, 500);
  assert.equal(report.latency.contextMs, turn.contextMs);
  assert.equal(report.latency.routeMs, turn.routeMs);
  assert.equal(report.latency.firstTokenMs, turn.firstTokenMs);
});
