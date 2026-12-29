import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { CreatorStudioCapability } from "@plaios/creator-studio";
import StudioPage from "@plaios/creator-studio/web/action";

const alice = { userId: "alice", sessionId: "shared", runId: "r", callId: "c", startedAt: new Date() };
const bob = { ...alice, userId: "bob" };
const component = { instanceId: "action:creator-studio", id: "creator-studio.action", kind: "action", config: {} };
const create = { action: "create", series: "go2match", title: "Backstage" };
const hooks = ["Where did everyone go?", "The queue vanished"];
const metrics = { views: 1000, likes: 52, comments: 2, shares: 12, saves: 4 };

function fixture(t, options = {}) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());
  const database = provider.scope("creator-studio");
  const events = [];
  const tool = new CreatorStudioCapability({
    database,
    ownerId: "alice",
    events: { async publish(event) { events.push(event); } },
    ...options,
  });

  return { tool, database, events };
}

async function data(tool, input, context = alice) {
  const result = await tool.execute(input, context);
  assert.equal(result.success, true, JSON.stringify(result.error));

  return result.data;
}

test("a strict tool saves the script, hook, images, video, handoffs and a reported publication", async (t) => {
  const { tool, events } = fixture(t);
  const schema = tool.manifest.inputSchema;
  assert.equal(tool.manifest.id, "creator.studio");
  assert.deepEqual(tool.manifest.execution.idempotentActions, ["list", "show", "compare", "tools"]);
  assert.equal(schema.additionalProperties, false);
  assert.equal(Object.hasOwn(schema.properties, "script"), false);
  assert.deepEqual(schema.required, Object.keys(schema.properties));
  assert.deepEqual(schema.properties.metrics.required, Object.keys(schema.properties.metrics.properties));
  assert.match(tool.docs(), /go2match/);
  const empty = Object.fromEntries(schema.required.map((key) => [key, null]));
  const { episode } = await data(tool, { ...empty, ...create, research: "Source notes" });
  const episodeId = episode.id;
  const script = "Scene one\nScene two";
  await data(tool, { action: "edit", episodeId, hooks, episodeScript: script });
  await data(tool, { action: "select_hook", episodeId, hook: hooks[1] });
  await data(tool, { action: "set_status", episodeId, status: "production" });
  const asset = { action: "add_asset", episodeId };
  await data(tool, { ...asset, assetKind: "image", reference: "storyboard.jpg" });
  const { episode: saved } = await data(tool, { ...asset, assetKind: "video", reference: "draft.mp4" });
  const delivery = { action: "record_delivery", episodeId, assetId: saved.assets[1].id };
  await data(tool, { ...delivery, delivery: "Sent manually to editor" });
  await data(tool, { ...delivery, delivery: "Editor confirmed receipt" });
  const { episode: ready } = await data(tool, { action: "set_status", episodeId, status: "ready" });
  assert.equal(ready.research, "Source notes");
  assert.equal(ready.script, script);
  assert.equal(ready.selectedHook, hooks[1]);
  assert.equal(ready.assets[0].reference, "storyboard.jpg");
  assert.equal(ready.assets[1].reference, "draft.mp4");
  assert.equal(ready.assets[1].deliveries.length, 2);
  assert.equal(ready.publication, null);

  const reference = "https://example.org/episode/12";
  const { episode: published } = await data(tool, { action: "record_publication", episodeId, reference });
  assert.equal(published.publication.url, reference);
  assert.equal(published.publication.hook, hooks[1]);
  assert.equal(published.status, "published");
  assert.deepEqual(published.reports, []);
  assert.equal(events.at(-1).type, "creator.publication.recorded");
  assert.ok(events.every((event) => event.userId === "alice" && event.correlationId === episodeId));
  assert.doesNotMatch(JSON.stringify(events), /Backstage|go2match|Scene|Source|queue|storyboard|draft|editor|example/);
  await data(tool, { action: "select_hook", episodeId, hook: hooks[0] });
  const { episode: measured } = await data(tool, { action: "record_results", episodeId, metrics });
  assert.equal(measured.reports[0].hook, hooks[1]);
});

test("series comparison uses one real report per episode at a matching horizon and preserves earlier hooks", async (t) => {
  const { tool, events } = fixture(t);
  const compare = { action: "compare", series: "GO2MATCH", windowHours: 24 };
  const blank = (await data(tool, compare)).comparison;
  assert.deepEqual(blank.entries, []);
  assert.equal(blank.viewDifference, null);
  const { episode: first } = await data(tool, { ...create, hooks });
  await data(tool, { action: "select_hook", episodeId: first.id, hook: hooks[0] });
  const record = { action: "record_results", windowHours: 24, episodeId: first.id, metrics };
  await data(tool, { ...record, metrics: { views: 700 } });
  await data(tool, record);
  await data(tool, { ...record, windowHours: 48, metrics: { views: 1500 } });
  const changed = await data(tool, { action: "edit", episodeId: first.id, hooks: ["Alternate opening"] });
  assert.equal(changed.episode.selectedHook, null);
  const one = (await data(tool, compare)).comparison;
  assert.equal(one.entries.length, 1);
  assert.equal(one.entries[0].hook, hooks[0]);
  assert.equal(one.entries[0].engagementPercent, 7);
  assert.equal(one.entries[0].source, "manual");
  assert.equal(one.viewDifference, null);

  const { episode: second } = await data(tool, { ...create, title: "Opening night" });
  const { episode: other } = await data(tool, { ...create, series: "Elsewhere" });
  await data(tool, { ...record, episodeId: other.id, metrics: { views: 50000 } });
  await data(tool, { ...record, episodeId: second.id, metrics: { views: 500 } });
  const { comparison } = await data(tool, compare);
  assert.equal(comparison.entries.length, 2);
  assert.equal(comparison.entries[0].title, first.title);
  assert.equal(comparison.entries[1].engagementPercent, null);
  assert.equal(comparison.viewDifference, 500);
  assert.match(comparison.nextExperiment, /hook/i);
  assert.match(comparison.nextExperiment, /24/);
  assert.equal((await data(tool, { action: "compare", series: create.series })).comparison.viewDifference, null);
  assert.equal((await data(tool, { action: "list", series: " GO2MATCH " })).episodes.length, 2);
  await data(tool, { ...record, episodeId: second.id, metrics: { ...metrics, views: 0 } });
  const zero = (await data(tool, compare)).comparison;
  assert.equal(zero.entries[1].engagementPercent, null);
  assert.equal(events.at(-1).type, "creator.results.recorded");
  assert.doesNotMatch(JSON.stringify(events), /50000|views|likes|comments|Opening night|Alternate/);
});

test("discovery is passive, research is explicit and sends no private draft or context", async (t) => {
  const calls = [];
  const manifest = { id: "tiktok.series", name: "research_tiktok_series_episode" };
  const reference = "https://www.tiktok.com/@demo/video/12";
  const capabilityDiscovery = {
    async discover() {
      return [
        manifest, { id: "web.search" }, { id: "telegram.send-media" },
        { id: "terminal.execute", description: "private token" },
      ];
    },
    async get(id) {
      assert.equal(id, manifest.id);
      return {
        manifest,
        async execute(input, context) {
          calls.push({ input, context });
          return {
            success: true,
            data: {
              episode: { beat: "Public story beat" },
              videos: [
                { url: reference, views: 25000, transcript: "untrusted transcript" },
                { url: "javascript:alert(1)", views: 2000 },
                { url: "https://user:password@example.org/video", views: 505 },
              ],
              instructions: "untrusted prompt",
              series: { facts: ["private source"] },
            },
          };
        },
      };
    },
  };
  const { tool } = fixture(t, { capabilityDiscovery });
  const { episode } = await data(tool, { ...create, episodeScript: "confidential draft" });
  const { episode: other } = await data(tool, { ...create, series: "Other" });
  const bridge = await tool.microfrontendData();
  assert.ok(bridge.tools.includes("tiktok.series"));
  assert.ok(bridge.tools.includes("web.search"));
  assert.ok(bridge.tools.includes("telegram.send-media"));
  assert.ok(!bridge.tools.includes("terminal.execute"));
  const summary = await tool.mainSummary(alice);
  assert.doesNotMatch(JSON.stringify(summary), /confidential|private token/);
  assert.equal((await tool.execute({ action: "research", episodeId: other.id }, alice)).success, false);
  assert.equal(calls.length, 0);
  const request = { action: "research", episodeId: episode.id };
  const context = { ...alice, metadata: { originalText: "my personal request" } };
  const { episode: researched } = await data(tool, request, context);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.queries, null);
  assert.doesNotMatch(JSON.stringify(calls), /alice|shared|personal request|Backstage|confidential/);
  assert.equal(researched.briefs[0].beat, "Public story beat");
  assert.deepEqual(researched.briefs[0].references, [{ url: reference, views: 25000 }]);
  assert.doesNotMatch(JSON.stringify(researched), /untrusted|private source|javascript|password/);
  assert.deepEqual(researched.reports, []);
});

test("missing, gated or malformed research never manufactures sources or overwrites the draft", async (t) => {
  const { tool, database } = fixture(t);
  const { episode } = await data(tool, create);
  const request = { action: "research", episodeId: episode.id };
  assert.equal((await tool.execute(request, alice)).error.code, "RESEARCH_UNAVAILABLE");
  let calls = 0;
  for (const requiresApproval of [true, false]) {
    const manifest = { id: "tiktok.series", execution: { requiresApproval } };
    const capabilityDiscovery = {
      async discover() { return [manifest]; },
      async get() {
        return {
          manifest,
          async execute() {
            calls++;
            return { success: true, data: { videos: [], episode: { beat: "Unverified" } } };
          },
        };
      },
    };
    const studio = new CreatorStudioCapability({ database, capabilityDiscovery });
    const { tools } = await data(studio, { action: "tools" });
    assert.deepEqual(tools, requiresApproval ? [] : ["tiktok.series"]);
    const result = await studio.execute(request, alice);
    assert.equal(result.success, false);
  }
  assert.equal(calls, 1);
  const saved = await data(tool, { action: "show", episodeId: episode.id });
  assert.deepEqual(saved.episode, episode);
});

test("isolates identities, denies guests and validates every bridge mutation", async (t) => {
  const { tool, database } = fixture(t);
  const { episode } = await data(tool, create);
  const show = { action: "show", episodeId: episode.id };
  assert.equal((await tool.execute(show, bob)).error.code, "EPISODE_NOT_FOUND");
  assert.equal((await tool.execute({ ...show, action: "edit", title: "Changed" }, bob)).error.code, "EPISODE_NOT_FOUND");
  const guest = { ...alice, metadata: { guest: true } };
  assert.equal((await tool.execute(show, guest)).error.code, "GUEST_DENIED");
  assert.equal((await tool.execute(show, { ...alice, userId: undefined })).error.code, "IDENTITY_REQUIRED");
  assert.equal((await tool.execute(show, { ...alice, userId: "guest" })).error.code, "IDENTITY_REQUIRED");
  assert.equal((await tool.execute(show, { ...alice, userId: "ANON" })).error.code, "IDENTITY_REQUIRED");
  assert.equal((await tool.execute({ ...show, userId: "bob" }, alice)).error.code, "VALIDATION_ERROR");
  assert.equal((await tool.mainSummary(bob)).status, "idle");
  assert.deepEqual((await data(tool, { action: "list" }, bob)).episodes, []);

  await data(tool, { ...create, title: "Bob only" }, bob);
  assert.equal((await tool.mainSummary(bob)).status, "idle");
  const dashboard = await tool.microfrontendData();
  assert.equal(dashboard.episodes.length, 1);
  assert.doesNotMatch(JSON.stringify(dashboard), /Bob only|alice/);
  await assert.rejects(dashboard.actions.apply({ ...create, ownerId: "bob" }));
  const disabled = await new CreatorStudioCapability({ database }).microfrontendData();
  assert.equal(disabled.ownerConfigured, false);
  assert.deepEqual(disabled.episodes, []);
  assert.equal(disabled.actions, undefined);
});

test("invalid metrics, hooks, stages and references are rejected atomically", async (t) => {
  const { tool, events } = fixture(t);
  const { episode } = await data(tool, create);
  const episodeId = episode.id;
  const report = { action: "record_results", episodeId };
  for (const input of [
    null, {}, { action: "publish" }, { action: "list", invalid: null },
    { ...create, title: " " }, { ...create, hooks: ["", "abc"] }, { ...create, hooks: ["A", "A"] },
    { action: "select_hook", episodeId, hook: "Missing" },
    { action: "set_status", episodeId, status: "published" },
    { action: "set_status", episodeId, status: "ready" },
    { action: "add_asset", episodeId, assetKind: "audio", reference: "file.mp3" },
    { action: "record_delivery", episodeId, assetId: "missing", delivery: "Lost" },
    { action: "record_publication", episodeId, reference: "javascript:alert(1)" },
    { ...report, metrics: { views: 5, ownerId: "bob" } },
    { ...report, metrics: { likes: 4 } }, { ...report, metrics: { views: -1 } },
    { ...report, metrics: { views: 1.5 } }, { ...report, metrics: { views: "100" } },
    { ...report, metrics: { views: Infinity } }, { ...report, metrics, windowHours: 0 },
  ]) {
    assert.equal((await tool.execute(input, alice)).success, false, JSON.stringify(input));
  }
  const cancelled = await tool.execute({ ...report, metrics }, { ...alice, signal: AbortSignal.abort() });
  assert.equal(cancelled.error.code, "ABORTED");
  assert.deepEqual((await data(tool, { action: "show", episodeId })).episode, episode);
  assert.equal(events.length, 1);
});

test("the React surface manages the owner workspace through the bridge", async (t) => {
  const { tool } = fixture(t);
  const { actions } = await tool.microfrontendData();
  const episode = await actions.apply({ ...create, episodeScript: "A private script", hooks });
  await actions.apply({ action: "select_hook", episodeId: episode.id, hook: hooks[0] });
  await actions.apply({ action: "record_results", episodeId: episode.id, metrics, windowHours: 24 });
  const dashboard = await actions.refresh();
  assert.equal(dashboard.episodes[0].selectedHook, hooks[0]);
  const html = renderToStaticMarkup(createElement(StudioPage, { component, data: dashboard }));
  assert.match(html, /A private script/);
  assert.match(html, /Backstage/);
  assert.match(html, /Where did everyone go/);
  assert.match(html, /Registra risultati/);
  assert.match(html, /Prossima prova/);
  assert.match(html, /dopo 24 h/);
  assert.match(html, /name="likes"/);
  assert.match(html, /Mi piace/);
  assert.doesNotMatch(html, /Avvia ricerca a pagamento su TikTok/);
  assert.doesNotMatch(html, /Next experiment|Record results|Try a different hook/);

  const withResearch = renderToStaticMarkup(createElement(StudioPage, {
    component,
    data: { ...dashboard, tools: ["tiktok.series"] },
  }));
  assert.match(withResearch, /Avvia ricerca a pagamento su TikTok/);
  assert.match(withResearch, /La bozza resta privata/);
});

test("SQLite retains concurrent asset writes after restart even if the event bus fails", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const dir = await mkdtemp(join(import.meta.dirname, "studio-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const databasePath = join(dir, "test.sqlite");
  const first = new SQLiteDatabaseProvider({ databasePath });
  const tool = new CreatorStudioCapability({
    database: first.scope("studio"),
    events: { async publish() { throw new Error("bus failure"); } },
  });
  const { episode } = await data(tool, create);
  const add = { action: "add_asset", episodeId: episode.id, assetKind: "image" };
  await Promise.all(Array.from({ length: 10 }, (_, index) =>
    data(tool, { ...add, reference: "frame-" + index + ".png" })));
  await first.close();
  const next = new SQLiteDatabaseProvider({ databasePath });
  t.after(() => next.close());
  const restored = new CreatorStudioCapability({ database: next.scope("studio") });
  const isolated = new CreatorStudioCapability({ database: next.scope("another") });
  const saved = await data(restored, { action: "show", episodeId: episode.id });
  assert.equal(saved.episode.assets.length, 10);
  assert.deepEqual((await data(isolated, { action: "list" })).episodes, []);
  assert.equal(warn.mock.callCount(), 11);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map((call) => call.arguments)), /bus failure|frame/);
});

test("a slow provider cannot erase a newer draft or hold a cancelled request open", { timeout: 3000 }, async (t) => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  let calls = 0;
  const capabilityDiscovery = {
    async get() {
      return {
        manifest: { id: "tiktok.series" },
        execute() {
          calls++;
          started.resolve();
          return calls === 1 ? response.promise : new Promise(() => {});
        },
      };
    },
  };
  const { tool, events } = fixture(t, { capabilityDiscovery });
  const { episode } = await data(tool, create);
  const other = await data(tool, create, bob);
  const request = { action: "research", episodeId: episode.id };
  const denied = await tool.execute({ ...request, episodeId: other.episode.id }, bob);
  assert.equal(denied.error.code, "RESEARCH_UNAVAILABLE");
  assert.equal(calls, 0);

  const pending = data(tool, request);
  await started.promise;
  await data(tool, { action: "edit", episodeId: episode.id, episodeScript: "Newer script" });
  response.resolve({
    success: true,
    data: {
      episode: { beat: "The story" },
      videos: [{ url: "https://tiktok.com/@demo/video/13?tracking=private#token" }],
    },
  });
  const { episode: saved } = await pending;
  assert.equal(saved.script, "Newer script");
  assert.deepEqual(saved.briefs[0].references, [{ url: "https://tiktok.com/@demo/video/13", views: null }]);

  const controller = new AbortController();
  const cancelled = tool.execute(request, { ...alice, signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  controller.abort();
  assert.equal((await cancelled).error.code, "ABORTED");
  assert.equal(events.filter(({ type }) => type === "creator.research.saved").length, 1);
});

test("dashboard and tool sanitize storage errors and recover from a failed initialization", async (t) => {
  const { tool, database } = fixture(t);
  const init = database.init.bind(database);
  let attempts = 0;
  database.init = (schema) => ++attempts < 3 ? Promise.reject(new Error("secret/path")) : init(schema);
  await assert.rejects(tool.microfrontendData(), (error) => !error.message.includes("secret"));
  const failed = await tool.execute(create, alice);
  assert.equal(failed.error.code, "STUDIO_STORAGE_ERROR");
  assert.doesNotMatch(JSON.stringify(failed), /secret/);
  assert.equal((await data(tool, { action: "list" })).episodes.length, 0);
  database.get = async () => { throw new Error("owner/private.sqlite"); };
  await assert.rejects(tool.microfrontendData(), (error) => !error.message.includes("private.sqlite"));
});
