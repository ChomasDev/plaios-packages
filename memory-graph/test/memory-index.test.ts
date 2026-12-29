import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Database, MemoryAssociation, MemoryIndex } from "@plaios/core/domain";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { GraphMemory } from "../src/index.js";

const now = new Date("2026-01-02T03:04:05Z");
const owner = "owner";
const edge: MemoryAssociation = {
  sourceId: "source",
  targetId: "target",
  type: "retrieved-context",
  userId: owner,
  metadata: { origin: "test" },
};

async function fixture(t: TestContext) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());

  const database = provider.scope("memory-index");
  const config = { database, now: () => now, accessBoost: 1 };
  const graph = new GraphMemory(config);
  const index: MemoryIndex = graph;

  for (const [id, userId] of [["source", owner], ["target", owner], ["other", "different"]] as const) {
    await graph.remember({ id, userId, kind: "semantic", content: "Faro " + id, createdAt: now });
  }

  return { graph, index, database, config, provider };
}

test("candidate reads leave access metadata untouched, then only unique owned IDs are reinforced", async (t) => {
  const { graph, index, database } = await fixture(t);
  const query = { text: "Faro", userId: owner, reinforce: false };
  const candidates = await graph.recall(query);

  assert.equal(candidates.length, 2);
  assert.ok(candidates.every(({ metadata }) => metadata?.graphAccessCount === 0 && metadata.graphWeight === 1));
  assert.equal((await database.get("nodes", "source"))?.lastAccessedAt, null);

  await index.reinforce(["target", "target", "missing", "other"], owner);
  const after = await graph.recall(query);
  const selected = after.find(({ id }) => id === "target");
  assert.equal(selected?.metadata?.graphAccessCount, 1);
  assert.equal(selected?.metadata?.graphWeight, 2);
  assert.deepEqual((await database.get("nodes", "target"))?.lastAccessedAt, now);
  assert.equal((await database.get("nodes", "source"))?.accessCount, 0);
  assert.equal((await database.get("nodes", "other"))?.accessCount, 0);
});

test("automatic and explicit access boosts never lose increments on simultaneous reads", async (t) => {
  const { graph, config, provider, database } = await fixture(t);
  const other = new GraphMemory({ ...config, database: provider.scope("memory-index") });

  await Promise.all(Array.from({ length: 10 }, async () => Promise.all([
    graph.get("source"),
    graph.recall({ userId: owner }),
    other.reinforce(["source", "source"], owner),
  ])));

  const node = await database.get("nodes", "source");
  assert.equal(node?.accessCount, 30);
  assert.equal(node?.weight, 31);
  assert.equal((await database.get("nodes", "target"))?.accessCount, 10);
});

test("association validates both endpoints, the named owner and every caller-controlled field", async (t) => {
  const { graph, index, database } = await fixture(t);

  for (const userId of ["", " ", "guest", "anonymous", "unknown", "plaios-session:test", "owner\0"]) {
    await assert.rejects(index.reinforce(["source"], userId));
    await assert.rejects(graph.associate({ ...edge, userId }));
  }

  for (const invalid of [
    { userId: "different" },
    { sourceId: "other" },
    { targetId: "other" },
    { sourceId: "missing" },
    { targetId: "source" },
    { type: "  " },
    { type: "x\0y" },
    { id: "injected" },
    { metadata: { userId: "different" } },
    { metadata: { guest: true } },
  ]) {
    await assert.rejects(graph.associate({ ...edge, ...invalid }));
  }

  assert.equal((await database.get("edges", {})).length, 0);

  const request = structuredClone(edge);
  const save = graph.associate(request);
  request.targetId = "other";
  await save;
  await graph.associate(edge);

  assert.deepEqual((await index.neighbors("source")).map(({ id }) => id), ["target"]);
  const rows = await database.get("edges", {});
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]?.metadata, { origin: "test" });
});

test("a concurrent deletion and foreign ID reuse cannot redirect links or access boosts", async (t) => {
  const { graph, config, provider, database } = await fixture(t);
  const second = new GraphMemory({ ...config, database: provider.scope("memory-index") });
  const remove = graph.forget("target");
  const add = graph.remember({
    id: "target",
    userId: "different",
    kind: "semantic",
    content: "Different record",
    createdAt: now,
  });
  const stale = assert.rejects(second.associate(edge));
  await Promise.all([remove, add, stale, second.reinforce(["target"], owner)]);

  assert.equal((await database.get("nodes", "target"))?.userId, "different");
  assert.equal((await database.get("nodes", "target"))?.accessCount, 0);
  assert.equal((await database.get("edges", {})).length, 0);
});

test("node listings push scope, type and exclusion down to the database", async (t) => {
  const { graph, index, database } = await fixture(t);
  await graph.upsertNode({ id: "person", type: "people", label: "Ada", userId: owner, data: {} });
  await graph.upsertNode({ id: "foreign", type: "people", label: "Ada", userId: "different", data: {} });
  const get = database.get.bind(database);
  const queries: unknown[] = [];

  database.get = ((table: string, key: unknown) => {
    if (table === "nodes") queries.push(key);

    return get(table, key as string);
  }) as Database["get"];

  assert.deepEqual((await index.listNodes({ userId: owner, type: "people" })).map(({ id }) => id), ["person"]);
  assert.deepEqual((await index.listNodes({ userId: owner, excludeType: "memory" })).map(({ id }) => id), ["person"]);
  assert.deepEqual(await graph.listNodes({ userId: "" }), []);
  assert.deepEqual(queries, [
    { where: { userId: owner, type: "people" } },
    { where: { userId: owner }, exclude: { type: "memory" } },
  ]);
});
