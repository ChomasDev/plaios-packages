import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Database } from "@plaios/core/domain";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { GraphMemory } from "../src/index.js";

async function setup(t: TestContext) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const database = provider.scope("canvas");
  const ownerId = "owner";
  const graph = new GraphMemory({ database, ownerId, fallbackScanLimit: 1 });
  t.after(() => provider.close());

  for (const userId of [ownerId, "another"]) {
    for (const suffix of ["a", "b"]) {
      const id = userId + suffix;
      await graph.upsertNode({ id, userId, label: id, type: "people", data: {} });
    }

    await graph.associate({ userId, sourceId: userId + "a", targetId: userId + "b", type: "knows" });
  }

  await graph.remember({
    id: "guest-secret",
    kind: "working",
    userId: ownerId,
    content: "Private guest turn",
    metadata: { guest: true },
    createdAt: new Date(),
  });
  await graph.remember({ id: "unowned", kind: "working", content: "Anonymous", createdAt: new Date() });
  await database.add("edges", {
    id: "legacy-cross-user",
    sourceId: "ownera",
    targetId: "anotherb",
    type: "related",
    weight: 1,
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  return { graph, database };
}

test("the scene, counters and refresh only describe the owner, including after a browser write", async (t) => {
  const { graph, database } = await setup(t);
  const get = database.get.bind(database);

  database.get = ((table: string, key: unknown) => {
    if (typeof key === "object" && key !== null) {
      const { where } = key as { where?: Record<string, unknown> };

      if (table === "nodes") assert.equal(where?.userId, "owner");

      if (table === "edges") assert.match(String(where?.sourceId), /^(?:owner|memory-)/);
    }

    return get(table, key as string);
  }) as Database["get"];

  const data = await graph.microfrontendData();
  const { actions } = data;
  assert.ok(actions);

  for (const snapshot of [data, await actions.refresh()]) {
    assert.equal(snapshot.totalNodes, 2);
    assert.equal(snapshot.totalEdges, 1);
    assert.equal(snapshot.edges.length, 1);
    assert.equal(snapshot.nodes.length, 2);
    assert.doesNotMatch(JSON.stringify(snapshot), /another|guest-secret|Anonymous|legacy-cross-user/);
  }

  const forged = { content: "Incoming", userId: "another" };
  await assert.rejects(actions.remember(forged));
  const result = await actions.remember({ content: "New fact" });
  assert.equal(result.totalNodes, 3);
  assert.equal(result.nodes.find(({ label }) => label === "New fact")?.userId, "owner");
});

test("forget and clear are owner-only, even for legacy edges and graphs larger than recall limits", async (t) => {
  const { graph, database } = await setup(t);
  const { actions } = await graph.microfrontendData();
  assert.ok(actions);

  for (const id of ["anothera", "missing", "guest-secret", "unowned"]) {
    await assert.rejects(actions.forget(id), /unavailable/);
  }

  const after = await actions.forget("ownera");
  assert.equal(after.totalNodes, 1);
  assert.equal(after.totalEdges, 0);
  await actions.remember({ content: "Lista di cose da fare. ".repeat(120) });
  await assert.rejects(Reflect.apply(actions.clear, undefined, [{ userId: "another" }]));
  assert.equal((await actions.clear()).totalNodes, 0);
  assert.deepEqual((await database.get("nodes", {})).map(({ id }) => id).sort(),
    ["anothera", "anotherb", "guest-secret", "unowned"]);
  assert.deepEqual((await database.get("edges", {})).map(({ sourceId }) => sourceId), ["anothera"]);
});

test("invalid or absent host owners receive no data and no callable actions", async (t) => {
  const { database } = await setup(t);

  for (const ownerId of [undefined, "guest", "anonymous", " ", "unknown", "plaios-session:test"]) {
    const data = await new GraphMemory({ database, ownerId }).microfrontendData();
    assert.equal(data.available, false);
    assert.equal(data.actions, undefined);
    assert.deepEqual(data.nodes, []);
    assert.deepEqual(data.edges, []);
    assert.equal(data.totalNodes, 0);
    assert.equal(data.totalEdges, 0);
  }
});

test("forget checks ownership inside the write queue after concurrent reassignment", async (t) => {
  const { graph, database } = await setup(t);
  const { actions } = await graph.microfrontendData();
  assert.ok(actions);

  const first = graph.forget("ownera");
  const replacement = graph.remember({
    id: "ownera",
    userId: "another",
    content: "Another owner",
    kind: "semantic",
    createdAt: new Date(),
  });
  await Promise.all([first, replacement, assert.rejects(actions.forget("ownera"))]);

  assert.equal((await database.get("nodes", "ownera"))?.userId, "another");
  assert.equal((await actions.refresh()).totalNodes, 1);
});

test("guest records cannot create visible entities or leak through historic edges", async (t) => {
  const { graph, database } = await setup(t);
  const writer = new GraphMemory({
    database,
    embeddingProvider: { embed: async () => assert.fail("Guest data reached the embedder") },
    entityExtractor: { extract: async () => assert.fail("Guest data reached the extractor") },
    vectorStore: {
      upsert: async () => assert.fail("Guest data reached the vector store"),
      query: async () => [],
      remove: async () => {},
    },
  });
  await writer.remember({
    id: "guest-mentions",
    kind: "working",
    userId: "owner",
    content: { people: [{ name: "Guest person", role: "private" }] },
    metadata: { guest: true },
    createdAt: new Date(),
  });
  await database.add("edges", {
    id: "legacy-guest-edge",
    sourceId: "ownera",
    targetId: "guest-mentions",
    type: "related",
    weight: 1,
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const snapshot = await graph.microfrontendData();
  assert.equal(snapshot.totalNodes, 2);
  assert.equal(snapshot.totalEdges, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /Guest person/);
  assert.deepEqual((await graph.neighbors("ownera")).map(({ id }) => id), ["ownerb"]);
  assert.deepEqual(await graph.neighbors("guest-mentions"), []);
});
