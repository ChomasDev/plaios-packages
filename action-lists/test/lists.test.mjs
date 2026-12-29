import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { DefaultAgentLoop } from "@plaios/agent-loop";
import { InMemoryCapabilityDiscovery } from "@plaios/discovery-memory";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { ListsCapability } from "@plaios/action-lists";
import ListsPage from "@plaios/action-lists/web/action";

const telegram = {
  userId: "alice",
  sessionId: "shared-chat",
  runId: "test",
  callId: "test",
  startedAt: new Date(),
  metadata: { channel: "telegram" },
};

function fixture(t, options = {}) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());
  const database = provider.scope("action-lists");
  return new ListsCapability({ database, ...options });
}

function call(tool, action, listName = null, items = null, context = {}) {
  return tool.execute({ action, listName, items }, { ...telegram, ...context });
}

async function data(...args) {
  const result = await call(...args);
  assert.equal(result.success, true, JSON.stringify(result.error));
  return result.data;
}

test("adds batches, matches exact normalized names and reopens completed groceries", async (t) => {
  const tool = fixture(t);
  assert.deepEqual(await data(tool, "add", " Spesa ", ["Latte", "latte", "pane   fresco", "caffè"]), {
    listName: "Spesa", openCount: 3, completedCount: 0, changed: ["Latte", "pane fresco", "caffè"],
  });
  assert.deepEqual((await data(tool, "add", "SPESA", [" latte "])).changed, []);
  await data(tool, "complete", "spesa", ["LATTE", "caffe\u0300"]);
  assert.deepEqual(await data(tool, "show", "Spesa"), {
    listName: "Spesa", open: ["pane fresco"], completed: ["Latte", "caffè"],
  });
  await data(tool, "reopen", "spesa", ["caffè"]);
  assert.deepEqual((await data(tool, "add", "spesa", ["latte"])).changed, ["Latte"]);
  assert.deepEqual((await data(tool, "show", "spesa")).open, ["Latte", "pane fresco", "caffè"]);
  await data(tool, "remove", "spesa", ["latte", "LATTE", "pane fresco", "caffè"]);
  assert.deepEqual(await data(tool, "list"), { lists: [] });
});

test("a missing or invalid item rejects the entire edit, including removal", async (t) => {
  const tool = fixture(t);
  await data(tool, "add", "Spesa", ["pane", "latte intero"]);
  for (const action of ["complete", "remove"]) {
    assert.equal((await call(tool, action, "spesa", ["pane", "latte"])).error.code, "ITEM_NOT_FOUND");
  }
  for (const items of [["mele", "  "], ["pere", 23], ["f".repeat(161)], [], Array(51).fill("a"), null]) {
    assert.equal((await call(tool, "add", "spesa", items)).error.code, "VALIDATION_ERROR");
  }
  assert.deepEqual(await data(tool, "show", "spesa"), {
    listName: "Spesa", open: ["pane", "latte intero"], completed: [],
  });
});

test("scopes by runtime identity across Telegram senders, web sessions and guests", async (t) => {
  const tool = fixture(t);
  await data(tool, "add", "Idee", ["alice's note"]);
  const bob = { userId: "bob" };
  assert.deepEqual(await data(tool, "list", null, null, bob), { lists: [] });
  assert.equal((await call(tool, "show", "Idee", null, bob)).error.code, "LIST_NOT_FOUND");
  await data(tool, "add", "Idee", ["bob's note"], bob);
  const newSession = { sessionId: "after-new" };
  assert.deepEqual((await data(tool, "show", "Idee", null, newSession)).open, ["alice's note"]);
  assert.equal((await call(tool, "list", null, null, { userId: undefined })).error.code, "IDENTITY_REQUIRED");
  const guest = { metadata: { guest: true, channel: "telegram" } };
  assert.equal((await call(tool, "show", "Idee", null, guest)).error.code, "GUEST_DENIED");
  const forged = { action: "list", listName: null, items: null, userId: "alice" };
  assert.equal((await tool.execute(forged, { ...telegram, ...bob })).error.code, "VALIDATION_ERROR");

  const web = { userId: undefined, metadata: { channel: "web" }, sessionId: "alice" };
  assert.deepEqual(await data(tool, "list", null, null, web), { lists: [] });
  await data(tool, "add", "Idee", ["web only"], web);
  assert.deepEqual((await data(tool, "show", "Idee", null, web)).open, ["web only"]);
  assert.deepEqual(await data(tool, "list", null, null, { ...web, sessionId: "other" }), { lists: [] });
  const mappedWeb = { ...web, userId: "alice" };
  assert.deepEqual((await data(tool, "show", "Idee", null, mappedWeb)).open, ["alice's note"]);
});

test("Main shows only the configured owner's totals and the panel exposes only their lists", async (t) => {
  const tool = fixture(t, { ownerId: "alice" });
  assert.equal(tool.manifest.version, "0.1.1");
  const { actions, ...empty } = await tool.microfrontendData();
  assert.deepEqual(empty, { ownerConfigured: true, lists: [] });
  assert.deepEqual(Object.keys(actions), ["refresh", "edit"]);
  await data(tool, "add", "Spesa", ["pane", "latte"]);
  await data(tool, "complete", "Spesa", ["latte"]);
  await data(tool, "add", "Spesa", ["privato"], { userId: "bob" });
  await data(tool, "add", "Idee", ["anonima"], {
    metadata: { channel: "web", anonymous: true }, sessionId: "alice",
  });

  const main = await tool.mainSummary({ userId: "alice", locale: "it" });
  assert.equal(main.title, "Liste personali");
  assert.equal(main.icon, "list-checks");
  assert.equal(main.status, "ok");
  assert.deepEqual(main.metrics, [
    { label: "Liste", value: 1 },
    { label: "Da fare", value: 1 },
    { label: "Completate", value: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(main), /Spesa|pane|latte|privato|anonima/);
  assert.deepEqual((await tool.microfrontendData({ userId: "bob" })).lists, [
    { listName: "Spesa", open: ["pane"], completed: ["latte"] },
  ]);
  const english = await tool.mainSummary({ userId: "alice", locale: "en" });
  assert.equal(english.title, "Personal lists");
  assert.equal(english.metrics[1].label, "Open");

  for (const context of [{ userId: "bob" }, { userId: "alice", signal: AbortSignal.abort() }]) {
    assert.deepEqual(await tool.mainSummary(context), {
      title: "Personal lists", icon: "list-checks", status: "idle",
    });
  }
});

test("missing and reserved owner identities never reveal stored lists in management", async (t) => {
  for (const ownerId of [undefined, "", " alice ", "anon", "guest", "anonymous", "unknown", "plaios-session:alice"]) {
    const tool = fixture(t, { ownerId });
    await data(tool, "add", "Spesa", ["privato"]);
    assert.deepEqual(await tool.microfrontendData(), { ownerConfigured: false, lists: [] });
    assert.equal((await tool.mainSummary({ userId: "alice" })).metrics, undefined);
    assert.equal((await call(tool, "list", null, null, { userId: ownerId })).error.code, "IDENTITY_REQUIRED");
  }
});

test("serializes concurrent edits, checks owner limits and skips cancelled writes", async (t) => {
  const tool = fixture(t, { maxLists: "1", maxItemsPerList: "20" });
  const names = Array.from({ length: 20 }, (_, i) => `Task ${i}`);
  await Promise.all(names.map((name) => data(tool, "add", "Todo", [name])));
  assert.deepEqual((await data(tool, "show", "Todo")).open, names);
  assert.equal((await call(tool, "add", "Todo", ["extra"])).error.code, "ITEM_LIMIT");
  assert.equal((await call(tool, "add", "Other", ["one"])).error.code, "LIST_LIMIT");
  await data(tool, "add", "Other", ["one"], { userId: "bob" });
  const cancelled = { signal: AbortSignal.abort() };
  assert.equal((await call(tool, "remove", "Todo", names, cancelled)).error.code, "ABORTED");
  assert.deepEqual(await data(tool, "list"), {
    lists: [{ listName: "Todo", openCount: 20, completedCount: 0 }],
  });
});

test("recovers from a transient initialization error without exposing database details", async (t) => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());
  const database = provider.scope("action-lists");
  assert.throws(() => new ListsCapability({}), /database/);
  assert.throws(() => new ListsCapability({ database, maxLists: "0" }), /maxLists/);
  assert.throws(() => new ListsCapability({ database, maxItemsPerList: "1.5" }), /maxItemsPerList/);
  const init = database.init.bind(database);
  let attempts = 0;
  database.init = async (structure) => {
    if (++attempts === 1) throw new Error("storage error in sensitive/path");
    return init(structure);
  };
  const tool = new ListsCapability({ database });
  const failure = await call(tool, "add", "Spesa", ["latte"]);
  assert.equal(failure.error.code, "LISTS_STORAGE_ERROR");
  assert.equal(failure.error.retryable, true);
  assert.doesNotMatch(failure.error.message, /sensitive/);
  assert.deepEqual(await data(tool, "list"), { lists: [] });
  await data(tool, "add", "Spesa", ["latte"]);
  assert.equal(attempts, 2);
});

test("persists in SQLite through a full provider restart, isolated by namespace", async (t) => {
  const directory = await mkdtemp(join(import.meta.dirname, "lists-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "test.sqlite");
  const first = new SQLiteDatabaseProvider({ databasePath });
  try {
    const tool = new ListsCapability({ database: first.scope("action-lists") });
    await data(tool, "add", "Progetto", ["scrivere", "rileggere"]);
    await data(tool, "complete", "Progetto", ["scrivere"]);
  } finally {
    await first.close();
  }
  const second = new SQLiteDatabaseProvider({ databasePath });
  try {
    const restored = new ListsCapability({ database: second.scope("action-lists") });
    assert.deepEqual(await data(restored, "show", "Progetto"), {
      listName: "Progetto", open: ["rileggere"], completed: ["scrivere"],
    });
    const separate = new ListsCapability({ database: second.scope("another-instance") });
    assert.deepEqual(await data(separate, "list"), { lists: [] });
  } finally {
    await second.close();
  }
});

test("the real discovery and agent loop expose a strict tool and pass the sender's identity", async (t) => {
  const tool = fixture(t);
  const discovery = new InMemoryCapabilityDiscovery();
  await discovery.register(tool);
  const text = "Aggiungi pane e latte alla lista della spesa";
  const [selected] = await discovery.discover({ text });
  assert.equal(selected.id, "lists.manage");
  assert.match(tool.docs(), /Spesa/);
  assert.equal(typeof ListsPage, "function");
  const model = {
    async processWithFunctions(_input, [definition]) {
      assert.equal(definition.name, "manage_lists");
      assert.equal(definition.strict, true);
      assert.equal(definition.inputSchema.additionalProperties, false);
      assert.deepEqual(definition.inputSchema.required, Object.keys(definition.inputSchema.properties));
      const result = await definition.execute(selected.examples[0].arguments, { callId: "one" });
      assert.deepEqual(result.data.changed, ["pane", "latte"]);
      return { type: "text", text: "Ho aggiunto pane e latte." };
    },
  };
  const loop = new DefaultAgentLoop({ model, capabilityDiscovery: discovery });
  const message = { id: "tg-1", channel: "telegram", sessionId: "test", userId: "alice", text, createdAt: new Date() };
  await loop.run(message, { capabilityIds: [selected.id] });
  assert.deepEqual((await data(tool, "show", "Spesa")).open, ["pane", "latte"]);
});
