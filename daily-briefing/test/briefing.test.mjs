import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { DailyBriefingAdapter } from "@plaios/daily-briefing";
import BriefingPage from "@plaios/daily-briefing/web/input";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const owner = { userId: "alice" };
const morning = Date.parse("2026-03-28T07:00:00Z");
const schedule = {
  enabled: true,
  time: "08:00",
  timezone: "Europe/Rome",
  preferredOutputChannel: "private-output",
  sources: null,
};
const entries = [
  {
    instanceId: "action:lists",
    summary: { title: "Lists", status: "ok", metrics: [{ label: "Open", value: 3 }] },
  },
  {
    instanceId: "input:daily-briefing",
    summary: { title: "Do not repeat myself", status: "attention" },
  },
  {
    instanceId: "action:projects",
    summary: {
      title: "Projects",
      description: "Current priorities",
      status: "attention",
      token: "secret-field",
      items: [
        { id: "1", status: "ok", title: "Completed task" },
        { id: "2", status: "blocked", title: "Release blocked", detail: "Waiting for review" },
      ],
    },
  },
  {
    instanceId: "action:quiet",
    summary: { title: "No activity", status: "idle" },
  },
];

function fixture(t, options = {}, now = morning) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now });
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const database = provider.scope("input-daily-briefing");
  const calls = [];
  const main = {
    async summaries(context) {
      calls.push(context.userId);
      return entries;
    },
  };
  const plugin = new DailyBriefingAdapter({ database, ownerId: "alice", main, ...options });

  t.after(async () => {
    await plugin.close();
    await provider.close();
  });

  return { plugin, database, calls, main };
}

async function start(plugin, messages = []) {
  const running = plugin.start((message) => { messages.push(message); });
  await setImmediate();

  return async () => {
    await plugin.stop();
    await running;
  };
}

async function tick(t, now) {
  t.mock.timers.setTime(now - 60_000);
  t.mock.timers.tick(60_000);
  await setImmediate();
}

test("Main reads only local state, the tool ranks alerts and manual generation never sends", async (t) => {
  const { plugin, calls } = fixture(t);
  const messages = [];
  const stop = await start(plugin, messages);
  assert.equal((await plugin.mainSummary(owner)).status, "idle");
  assert.equal(calls.length, 0);

  const data = await plugin.microfrontendData();
  assert.equal(data.listening, true);
  assert.equal(data.snapshot.settings.enabled, false);
  assert.equal(data.snapshot.settings.preferredOutputChannel, null);
  assert.equal(data.sources.some((source) => source.instanceId === "input:daily-briefing"), false);

  const result = await plugin.execute({}, owner);
  assert.equal(result.success, true);
  assert.deepEqual(result.data.highlights.map((item) => item.title), ["Projects", "Lists"]);
  assert.match(result.data.highlights[0].details[0], /Release blocked.*Waiting for review/);
  assert.match(result.data.highlights[1].details.join(" "), /Open.*3/);
  assert.doesNotMatch(JSON.stringify(result), /secret-field|repeat myself|alice/);
  const before = calls.length;
  assert.equal((await plugin.mainSummary(owner)).status, "attention");
  assert.equal(calls.length, before);

  await tick(t, morning + 60_000);
  assert.equal(calls.length, before);
  assert.equal(calls.every((user) => user === "alice"), true);
  assert.equal(messages.length, 0);
  assert.deepEqual(plugin.manifest.inputSchema.required, []);
  assert.equal(plugin.manifest.inputSchema.additionalProperties, false);
  assert.match(plugin.docs(), /private/i);
  await stop();
});

test("rejects guest, missing, forged, cross-owner and cancelled requests before directory access", async (t) => {
  const { plugin, database, main, calls } = fixture(t);
  assert.throws(() => new DailyBriefingAdapter({ main }), /database/);
  assert.throws(() => new DailyBriefingAdapter({ database }), /main/);

  for (const context of [
    {}, { userId: "bob" }, { ...owner, metadata: { guest: true } }, { ...owner, signal: AbortSignal.abort() },
  ]) {
    assert.equal((await plugin.execute({}, context)).success, false);
  }

  for (const input of [{ userId: "bob" }, { preferredOutputChannel: "anything" }, [], null]) {
    assert.equal((await plugin.execute(input, owner)).error.code, "VALIDATION_ERROR");
  }

  assert.equal((await plugin.mainSummary({ userId: "bob" })).status, "idle");
  const anonymous = new DailyBriefingAdapter({ database, main });
  const stop = await start(anonymous);
  const data = await anonymous.microfrontendData();
  assert.equal(data.configured, false);
  assert.equal(data.actions, undefined);
  assert.equal((await anonymous.execute({}, owner)).success, false);
  await stop();
  await anonymous.close();
  assert.equal(calls.length, 0);
});

test("source selection clears excluded content, supports none and cannot enable a guessed owner", async (t) => {
  const { plugin } = fixture(t);
  const { actions, snapshot } = await plugin.microfrontendData();
  assert.equal((await actions.generate()).latest.highlights.length, 2);
  const selected = { ...snapshot.settings, sources: ["action:lists"] };
  const saved = await actions.save(selected);
  assert.doesNotMatch(JSON.stringify(saved), /Projects|Waiting for review/);
  const briefing = await actions.generate();
  assert.deepEqual(briefing.latest.highlights.map((item) => item.title), ["Lists"]);
  assert.equal((await plugin.mainSummary(owner)).status, "ok");

  for (const change of [
    { ownerId: "bob" }, { enabled: "yes" }, { time: "24:00" }, { time: "8:7" },
    { timezone: "Mars/Outpost" }, { preferredOutputChannel: "chat/other user" },
    { sources: ["action:lists", "action:lists"] }, { sources: [1] }, { sources: [""] },
  ]) {
    await assert.rejects(actions.save({ ...schedule, ...change }));
  }

  assert.deepEqual((await plugin.microfrontendData()).snapshot.settings, selected);
  await actions.save({ ...selected, sources: [] });
  assert.deepEqual((await plugin.execute({}, owner)).data.highlights, []);
  assert.equal((await plugin.mainSummary(owner)).status, "idle");
});

test("fires at the configured local time, survives a DST change and suppresses unchanged summaries", async (t) => {
  const { plugin, main } = fixture(t, {}, morning - 60_000);
  const messages = [];
  const { actions } = await plugin.microfrontendData();
  await actions.save(schedule);
  const stop = await start(plugin, messages);
  assert.equal(messages.length, 0);

  await tick(t, morning);
  assert.equal(messages.length, 1);
  const [message] = messages;
  assert.equal(message.userId, "alice");
  assert.equal(message.channel, "daily-briefing");
  assert.equal(message.metadata.proactive, true);
  assert.equal(message.metadata.notificationOnly, true);
  assert.equal(message.metadata.preferredOutputChannel, "private-output");
  assert.match(message.text, /Projects[\s\S]*Release blocked[\s\S]*Lists/);
  assert.doesNotMatch(message.text, /secret-field|repeat myself/);

  main.summaries = async () => [...entries].reverse();
  await tick(t, Date.parse("2026-03-29T06:00:00Z"));
  assert.equal(messages.length, 1);
  assert.deepEqual((await plugin.microfrontendData()).snapshot.lastCheck, {
    date: "2026-03-29",
    result: "unchanged",
  });

  main.summaries = async () => [{ instanceId: "action:new", summary: { title: "New update" } }];
  await tick(t, Date.parse("2026-03-30T05:59:00Z"));
  assert.equal(messages.length, 1);
  await tick(t, Date.parse("2026-03-30T06:00:00Z"));
  assert.equal(messages.length, 2);
  assert.match(messages[1].text, /New update/);
  await stop();
  await tick(t, Date.parse("2026-03-31T06:00:00Z"));
  assert.equal(messages.length, 2);
});

test("automatic summaries are local without an explicit channel and skip empty sources", async (t) => {
  const { plugin, main } = fixture(t);
  const messages = [];
  const { actions } = await plugin.microfrontendData();
  await actions.save({ ...schedule, preferredOutputChannel: null });
  const stop = await start(plugin, messages);
  const { snapshot } = await plugin.microfrontendData();
  assert.equal(snapshot.latest.highlights.length, 2);
  assert.equal(snapshot.lastCheck.result, "saved");
  assert.equal(messages.length, 0);
  await actions.save(schedule);
  main.summaries = async () => [];
  await tick(t, Date.parse("2026-03-29T06:00:00Z"));
  assert.equal(messages.length, 0);
  await stop();
});

test("deduplicates across a full provider restart, including the repeated DST hour", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.parse("2026-10-25T00:30:00Z") });
  const directory = await mkdtemp(join(import.meta.dirname, "briefing-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const messages = [];
  const main = { summaries: async () => entries };

  for (const first of [true, false]) {
    const provider = new SQLiteDatabaseProvider({ databasePath: join(directory, "briefing.sqlite") });
    const database = provider.scope("input-daily-briefing");
    const plugin = new DailyBriefingAdapter({ database, main, ownerId: "alice" });

    try {
      if (first) {
        const { actions } = await plugin.microfrontendData();
        await actions.save({ ...schedule, time: "02:30" });
      } else {
        t.mock.timers.setTime(Date.parse("2026-10-25T01:30:00Z"));
        main.summaries = async () => [entries[0]];
      }

      const stop = await start(plugin, messages);
      assert.equal(messages.length, 1);
      const data = await plugin.microfrontendData();
      assert.equal(data.snapshot.latest.highlights.length, 2);
      assert.equal(data.snapshot.lastCheck.result, "sent");
      assert.equal(data.snapshot.settings.time, "02:30");
      await stop();
    } finally {
      await plugin.close();
      await provider.close();
    }
  }
});

test("handles a failed listener without retrying an uncertain delivery or exposing its error", async (t) => {
  const { plugin } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  await actions.save(schedule);
  let attempts = 0;
  const running = plugin.start(() => {
    attempts++;
    throw new Error("secret transport key");
  });
  await setImmediate();
  await tick(t, morning + 60_000);
  await plugin.stop();
  await running;
  assert.equal(attempts, 1);
  const data = await plugin.microfrontendData();
  assert.equal(data.snapshot.lastCheck.result, "failed");
  assert.doesNotMatch(JSON.stringify(data), /secret transport/);
  assert.equal((await plugin.mainSummary(owner)).status, "attention");
});

test("keeps the previous snapshot when the directory fails and never exposes raw errors", async (t) => {
  const { plugin, main } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  const saved = await actions.generate();
  main.summaries = async () => { throw new Error("secret path"); };
  const failed = await plugin.execute({}, owner);
  assert.equal(failed.success, false);
  assert.doesNotMatch(JSON.stringify(failed), /secret path/);
  await assert.rejects(actions.generate(), (error) => !error.message.includes("secret path"));
  const data = await plugin.microfrontendData();
  assert.equal(data.snapshot.latest.generatedAt, saved.latest.generatedAt);
  assert.ok(data.error);
  assert.doesNotMatch(JSON.stringify(data), /secret path/);
});

test("renders a responsive private snapshot with escaped text and setup guidance", async (t) => {
  const { plugin, main } = fixture(t);
  main.summaries = async () => [{ instanceId: "a", summary: { title: "<b>News</b>" } }];
  await plugin.execute({}, owner);
  const component = { kind: "input", instanceId: "input:daily-briefing" };
  const page = (data) => renderToStaticMarkup(createElement(BriefingPage, { component, data }));
  const html = page(await plugin.microfrontendData());
  assert.match(html, /&lt;b&gt;News&lt;\/b&gt;/);
  assert.match(html, /Genera ora/);
  assert.match(html, /Fuso orario/);
  assert.match(html, /senza inviare notifiche/);
  assert.match(page({ configured: false, sources: [] }), /AGENT_OS_USER_ID/);
});

test("renders Italian schedule outcomes, local times and safe empty states without changing sources", () => {
  const component = { kind: "input", instanceId: "input:daily-briefing" };
  const page = (result, sources = null) => renderToStaticMarkup(createElement(BriefingPage, {
    component,
    data: {
      configured: true,
      listening: true,
      error: "secret-server-message",
      sources: [{ instanceId: "notes:home", title: "Work Notes" }],
      snapshot: {
        settings: { ...schedule, sources },
        lastCheck: { date: "2026-03-28", result },
        latest: { generatedAt: "2026-03-27T23:15:00Z", highlights: [] },
      },
    },
  }));

  const pending = page("pending");
  assert.match(pending, /28 marzo 2026.*00:15/);
  assert.match(pending, /Consegna non confermata/);
  assert.match(pending, /Nessuna novità/);
  assert.match(pending, /Work Notes/);
  assert.match(pending, /notes:home/);
  assert.match(pending, /private-output/);
  assert.doesNotMatch(pending, /secret-server-message|Time zone|Delivery/);
  assert.match(page("sent"), /Inoltrato al canale/);
  assert.match(page("failed"), /Invio non riuscito/);
  assert.match(page("saved"), /Salvato in privato/);
  assert.match(page("unchanged", []), /Seleziona almeno una fonte/);
});

test("an opt-out while Main is loading cancels delivery and does not restore old settings", async (t) => {
  const { plugin, main } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  await actions.save(schedule);
  let release;
  main.summaries = () => new Promise((resolve) => { release = resolve; });

  const messages = [];
  const stop = await start(plugin, messages);
  assert.equal(typeof release, "function");
  await actions.save({ ...schedule, enabled: false });
  release(entries);
  await setImmediate();
  await stop();

  main.summaries = async () => entries;
  const { snapshot } = await plugin.microfrontendData();
  assert.equal(snapshot.settings.enabled, false);
  assert.equal(snapshot.latest, undefined);
  assert.equal(messages.length, 0);
});

test("two live instances sharing SQLite reserve a single notification", async (t) => {
  const { plugin, database, main } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  await actions.save(schedule);
  const concurrent = new DailyBriefingAdapter({ database, main, ownerId: "alice" });
  const messages = [];
  const stops = await Promise.all([start(plugin, messages), start(concurrent, messages)]);
  await Promise.all(stops.map((stop) => stop()));
  assert.equal(messages.length, 1);
  assert.equal((await database.get("deliveries")).length, 1);
  assert.equal((await plugin.microfrontendData()).snapshot.lastCheck.result, "sent");
});

test("honors the selected source list on scheduled runs and clips private notification contents", async (t) => {
  const { plugin, main } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  const bulky = Array.from({ length: 20 }, (_, i) => ({
    instanceId: "action:source" + i,
    summary: {
      title: "Source " + i,
      items: Array.from({ length: 10 }, (_, n) => ({
        id: String(n),
        title: "password=secret" + n + " " + n + "x".repeat(300),
      })),
    },
  }));
  main.summaries = async () => [...entries, ...bulky];
  await actions.save({ ...schedule, sources: bulky.map(({ instanceId }) => instanceId) });
  const messages = [];
  const stop = await start(plugin, messages);
  await stop();
  assert.equal(messages.length, 1);
  assert.ok(messages[0].text.length <= 3500);
  assert.doesNotMatch(messages[0].text, /secret|Projects|Lists/);
  const { snapshot } = await plugin.microfrontendData();
  assert.equal(snapshot.latest.highlights.length, 12);
  assert.doesNotMatch(JSON.stringify(snapshot), /secret|Projects|Lists/);
});

test("a manual read before the scheduled hour suppresses an identical notification", async (t) => {
  const { plugin } = fixture(t, {}, morning - 60_000);
  const { actions } = await plugin.microfrontendData();
  await actions.save(schedule);
  await actions.generate();
  const messages = [];
  const stop = await start(plugin, messages);
  await tick(t, morning);
  assert.equal(messages.length, 0);
  assert.equal((await plugin.microfrontendData()).snapshot.lastCheck.result, "unchanged");
  await stop();
});

test("catches up through the missing spring hour and refuses a second listener", async (t) => {
  const beforeGap = Date.parse("2026-03-29T00:59:00Z");
  const { plugin } = fixture(t, {}, beforeGap);
  const { actions } = await plugin.microfrontendData();
  await actions.save({ ...schedule, time: "02:30" });
  const messages = [];
  const stop = await start(plugin, messages);
  await assert.rejects(plugin.start(() => {}), /already listening/);
  assert.equal(messages.length, 0);
  await tick(t, beforeGap + 60_000);
  assert.equal(messages.length, 1);
  await tick(t, beforeGap + 120_000);
  assert.equal(messages.length, 1);
  await stop();
});

test("separates saved settings and private summaries when the host changes owner", async (t) => {
  const { plugin, database } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  await actions.save(schedule);
  await actions.generate();
  const another = new DailyBriefingAdapter({
    ownerId: "bob",
    database,
    main: { summaries: async () => [] },
  });
  const data = await another.microfrontendData();
  assert.equal(data.configured, true);
  assert.equal(data.snapshot.latest, undefined);
  assert.equal(data.snapshot.settings.enabled, false);
  assert.equal(data.snapshot.settings.preferredOutputChannel, null);
  assert.doesNotMatch(JSON.stringify(data), /Projects|private-output|alice/);
  assert.equal((await another.execute({}, owner)).success, false);
  await another.close();
});

test("never retries a reserved notification when the snapshot write was interrupted", async (t) => {
  const { plugin, database } = fixture(t);
  const { actions } = await plugin.microfrontendData();
  await actions.save(schedule);
  const save = database.set.bind(database);
  database.set = async (...args) => {
    database.set = save;
    throw new Error("storage interrupted");
  };
  const messages = [];
  const stop = await start(plugin, messages);
  assert.equal(messages.length, 0);
  await stop();
  const stopAgain = await start(plugin, messages);
  const data = await plugin.microfrontendData();
  await stopAgain();
  assert.equal(messages.length, 0);
  assert.equal(data.snapshot.lastCheck?.result, "pending");
  assert.equal((await plugin.mainSummary(owner)).status, "attention");
});
