import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { CapabilityExecutionContext, Database, Memory } from "@plaios/core/domain";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import {
  GraphMemory,
  type GraphWriteInput,
  MemoryEdgeType,
  MemoryNodeType,
} from "../src/index.js";
import { buildThreeGraphData } from "../src/graph-view-model.js";

test("builds a mutation-safe 3D graph model and drops orphaned links", () => {
  const sourceNodes = [
    { id: "person", type: "people", label: "Ada", weight: 1 },
    { id: "project", type: "project", label: "AgentOS", weight: 4 },
  ];
  const model = buildThreeGraphData(sourceNodes, [
    { id: "valid", sourceId: "person", targetId: "project", type: "builds", weight: 0.8 },
    { id: "orphan", sourceId: "person", targetId: "missing", type: "knows", weight: 0.5 },
  ]);

  assert.equal(model.nodes.length, 2);
  assert.equal(model.links.length, 1);
  assert.equal(model.links[0]?.source, "person");
  assert.equal(model.links[0]?.target, "project");
  assert.notEqual(model.nodes[0], sourceNodes[0]);
  assert.match(model.nodes[0]!.color, /^#/);
});

test("is a drop-in Memory and creates typed people and hobby nodes", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({ database: provider.scope("graph-test"), traversalDepth: 2 });
  const memory: Memory = graph;

  await memory.remember({
    id: "memory-alice",
    kind: "episodic",
    content: {
      people: [{ name: "Alice Chen", role: "designer", hobbies: ["rock climbing"] }],
      note: "We discussed the mobile redesign.",
    },
    createdAt: new Date("2026-01-01T00:00:00Z"),
    addedMemoryDate: new Date("2026-01-02T00:00:00Z"),
    factDate: new Date("2025-12-20T00:00:00Z"),
    userId: "user-1",
  });

  const aliceResults = await memory.recall({ text: "Alice", userId: "user-1", limit: 10 });
  assert.ok(aliceResults.some((entry) => entry.metadata?.graphNodeType === MemoryNodeType.Person));
  assert.ok(aliceResults.some((entry) => entry.id === "memory-alice"));
  const storedMemory = await memory.get("memory-alice");
  assert.equal(storedMemory?.addedMemoryDate?.toISOString(), "2026-01-02T00:00:00.000Z");
  assert.equal(storedMemory?.factDate?.toISOString(), "2025-12-20T00:00:00.000Z");

  const climbingResults = await memory.recall({ text: "rock climbing", userId: "user-1", limit: 10 });
  const hobby = climbingResults.find((entry) => entry.metadata?.graphNodeType === MemoryNodeType.Hobby);
  assert.equal((hobby?.content as { label?: string }).label, "rock climbing");
  assert.ok(climbingResults.some((entry) => entry.metadata?.graphNodeType === MemoryNodeType.Person));

  const person = aliceResults.find((entry) => entry.metadata?.graphNodeType === MemoryNodeType.Person)!;
  const neighbors = await graph.neighbors(person.id, 1);
  assert.ok(neighbors.some((node) => node.type === MemoryNodeType.Hobby));
  assert.ok(neighbors.some((node) => node.id === "memory-alice"));
  await provider.close();
});

test("reinforces recalled memories and decays their weight over time", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  let now = new Date("2026-01-01T00:00:00Z");
  const graph = new GraphMemory({
    database: provider.scope("weight-test"),
    accessBoost: 1,
    halfLifeMs: 1_000,
    now: () => new Date(now),
  });
  await graph.remember({ id: "weighted", kind: "semantic", content: "coffee", createdAt: now, importance: 1 });

  assert.equal((await graph.get("weighted"))?.importance, 1);
  assert.equal((await graph.get("weighted"))?.importance, 2);
  now = new Date(now.getTime() + 1_000);
  assert.equal((await graph.get("weighted"))?.importance, 1.5);
  await provider.close();
});

test("supports custom node types and weighted many-to-many links", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({ database: provider.scope("custom-test") });
  await graph.upsertNode({ id: "person-a", type: MemoryNodeType.Person, label: "Ada", data: { language: "English" } });
  await graph.upsertNode({ id: "recipe-a", type: "recipe", label: "Tiramisu", data: { cuisine: "Italian" } });
  await graph.link({ sourceId: "person-a", targetId: "recipe-a", type: MemoryEdgeType.RelatedTo, weight: 0.8 });

  assert.deepEqual((await graph.neighbors("person-a")).map((node) => node.id), ["recipe-a"]);
  assert.equal((await graph.recall({ text: "Tiramisu" }))[0]?.metadata?.graphNodeType, "recipe");
  await provider.close();
});

test("exposes a user-scoped capability for writing graph nodes and relationships", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({ database: provider.scope("capability-write-test") });

  const result = await graph.execute({
    nodes: [
      { ref: "valentina", type: "people", label: "Valentina Brisolin", attributes: [{ key: "description", value: "mysterious" }], weight: null, factDate: null },
      { ref: "alex", type: "people", label: "Alex", attributes: [], weight: null, factDate: null },
      { ref: "martina", type: "people", label: "Martina", attributes: [], weight: null, factDate: null },
      { ref: "federico", type: "people", label: "Federico", attributes: [], weight: null, factDate: null },
    ],
    edges: [
      { sourceRef: "valentina", targetRef: "alex", type: "friend-of", weight: null },
      { sourceRef: "valentina", targetRef: "martina", type: "friend-of", weight: null },
      { sourceRef: "valentina", targetRef: "federico", type: "friend-of", weight: null },
    ],
  }, {
    runId: "run-1",
    callId: "call-1",
    userId: "telegram-user",
    sessionId: "telegram-chat",
    startedAt: new Date(),
    metadata: { channel: "telegram", inputMessageId: "message-1" },
  });

  assert.equal(result.success, true);
  if (!result.success) return;
  assert.equal(result.data.nodes.length, 4);
  assert.equal(result.data.edges.length, 3);
  assert.equal(graph.manifest.id, "memory.graph.write");

  const results = await graph.recall({ text: "Valentina Brisolin", userId: "telegram-user", limit: 10 });
  const valentina = results.find((entry) => entry.id === result.data.nodes[0]?.id);
  assert.equal(valentina?.metadata?.graphNodeType, MemoryNodeType.Person);
  assert.equal((valentina?.content as { description?: string }).description, "mysterious");
  const neighbors = await graph.neighbors(result.data.nodes[0]!.id, 1);
  assert.deepEqual(new Set(neighbors.map(({ label }) => label)), new Set(["Alex", "Martina", "Federico"]));

  await provider.close();
});

test("rejects graph-write relationships whose endpoints are not in the request", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({ database: provider.scope("capability-validation-test") });
  const result = await graph.execute({
    nodes: [
      { ref: "valentina", type: "people", label: "Valentina", attributes: [], weight: null, factDate: null },
    ],
    edges: [
      { sourceRef: "valentina", targetRef: "missing", type: "friend-of", weight: null },
    ],
  }, {
    runId: "run-1",
    callId: "call-1",
    userId: "telegram-user",
    startedAt: new Date(),
  });

  assert.equal(result.success, false);
  if (!result.success) assert.equal(result.error.code, "VALIDATION_ERROR");
  await provider.close();
});

test("rejects edge weights that traversal cannot consume", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({ database: provider.scope("edge-weight-test") });
  await graph.upsertNode({ id: "left", type: "topic", label: "Left", data: {} });
  await graph.upsertNode({ id: "right", type: "topic", label: "Right", data: {} });

  await assert.rejects(
    graph.link({ sourceId: "left", targetId: "right", type: "related-to", weight: 1.1 }),
    /edge weight must be between 0 and 1/,
  );
  await provider.close();
});

test("uses vector candidates without globally scanning nodes", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const base = provider.scope("vector-test");
  let selectedId = "";
  const database = new Proxy(base, {
    get(target, property, receiver) {
      if (property !== "get") return Reflect.get(target, property, receiver);
      return (table: string, query?: unknown) => {
        if (table === "nodes" && typeof query === "object" && query !== null && !("where" in query)) {
          throw new Error("global node scan");
        }
        return (target.get as (table: string, query?: unknown) => unknown).call(target, table, query);
      };
    },
  }) as Database;
  const graph = new GraphMemory({
    database,
    vectorStore: {
      async upsert(id) { selectedId = id; },
      async query() { return [{ id: selectedId, score: 0.95 }]; },
      async remove() {},
    },
  });
  await graph.remember({ id: "vector-memory", kind: "semantic", content: "A semantic fact", createdAt: new Date() });

  assert.equal((await graph.recall({ text: "unrelated embedding query", limit: 1 }))[0]?.id, "vector-memory");
  await provider.close();
});

test("penalizes hub traversal so specific project relations rank first", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({ database: provider.scope("hub-test"), traversalDepth: 2 });
  await graph.upsertNode({ id: "project", type: "project", label: "Go2Match", data: {} });
  await graph.upsertNode({ id: "owner", type: MemoryNodeType.Person, label: "Thomas", data: {} });
  await graph.upsertNode({ id: "stripe", type: "technology", label: "Stripe Connect", data: {} });
  await graph.upsertNode({ id: "nexi", type: "technology", label: "Nexi", data: {} });
  await graph.link({ sourceId: "project", targetId: "owner", type: "created-by" });
  await graph.link({ sourceId: "project", targetId: "stripe", type: "uses" });
  await graph.link({ sourceId: "owner", targetId: "nexi", type: "has-experience-with" });

  const results = await graph.recall({ text: "Go2Match", limit: 4 });
  const stripe = results.findIndex((entry) => entry.id === "stripe");
  const nexi = results.findIndex((entry) => entry.id === "nexi");
  assert.ok(stripe >= 0);
  assert.ok(nexi === -1 || stripe < nexi);
  await provider.close();
});

test("hybrid fusion keeps an exact Italian entity match above noisy vectors", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({
    database: provider.scope("hybrid-fusion-test"),
    embeddingProvider: {
      async embed(texts) {
        return texts.map((text) =>
          text.includes("Alessia e la terza stagione") ? [0, 1] : [1, 0]
        );
      },
    },
  });

  for (let index = 0; index < 40; index += 1) {
    await graph.remember({
      id: `vector-noise-${index}`,
      kind: "semantic",
      content: `Unrelated vector result ${index}`,
      createdAt: new Date(2026, 0, index + 1),
      userId: "thomas",
    });
  }
  await graph.upsertNode({
    id: "life-arc-alessia",
    type: "event",
    label: "Alessia e la terza stagione",
    data: {},
    kind: "semantic",
    userId: "thomas",
  });

  const results = await graph.recall({
    text: "Conversation supplied through an OpenRouter-compatible API: USER: Cosa sai su Alessia?",
    userId: "thomas",
    limit: 5,
  });

  assert.equal(results[0]?.id, "life-arc-alessia");
  await provider.close();
});

test("exposes a live graph management bridge", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({ database: provider.scope("bridge-test"), ownerId: "alice" });

  let data = await graph.microfrontendData();
  assert.equal(data.available, true);
  assert.equal(data.totalNodes, 0);

  data = await data.actions!.remember({ content: "Alice enjoys rock climbing" });
  assert.ok(data.totalNodes >= 1);
  assert.ok(data.nodes.some(({ label }) => label.includes("Alice enjoys rock climbing")));

  data = await (await graph.microfrontendData()).actions!.clear();
  assert.equal(data.totalNodes, 0);
  await provider.close();
});

test("stores protocol nodes and lists them by type", async () => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const graph = new GraphMemory({ database: provider.scope("protocol-test") });
  await graph.upsertNode({
    id: "",
    type: MemoryNodeType.Protocol,
    label: "protocollo agentos",
    data: {
      trigger: "protocollo agentos",
      expansion: "Apri http://192.0.2.40:3100 sul Mac",
      url: "http://192.0.2.40:3100",
    },
    kind: "procedural",
    userId: "thomas",
    metadata: { namespace: "protocol" },
  });

  const protocols = await graph.listNodes({ type: MemoryNodeType.Protocol, userId: "thomas" });
  assert.equal(protocols.length, 1);
  assert.equal(protocols[0]?.type, MemoryNodeType.Protocol);
  assert.equal(protocols[0]?.label, "protocollo agentos");
  assert.equal((protocols[0]?.data as { url?: string }).url, "http://192.0.2.40:3100");
  await provider.close();
});

for (const legacy of [false, true]) {
  test(`durable recall keeps its node and edge budget for facts (legacy database: ${legacy})`, async (t) => {
    const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
    t.after(() => provider.close());

    const database = provider.scope("recall-budget");

    // Simulate older providers that accept query objects but ignore the new exclusion field.
    if (legacy) {
      const get = database.get.bind(database);

      database.get = ((table: string, key: unknown) => {
        if (typeof key === "object" && key !== null) {
          const { exclude: _, ...query } = key as Record<string, unknown>;
          return get(table, query);
        }

        return get(table, key as string);
      }) as Database["get"];
    }

    const graph = new GraphMemory({
      database,
      maxEdgesPerNode: 2,
      fallbackScanLimit: 2,
      minimumVectorSimilarity: 1,
      embeddingProvider: { embed: async (texts) => texts.map(() => []) },
      traversalDepth: 1,
    });

    const userId = "owner";
    const durableKinds = ["semantic", "episodic", "procedural"] as const;

    for (const [index, label] of ["Lighthouse", "Cyclamen"].entries()) {
      await graph.upsertNode({
        id: label,
        label,
        type: "project",
        data: {},
        kind: "semantic",
        userId,
        createdAt: new Date(index),
      });
    }

    for (let index = 0; index < 6; index += 1) {
      const id = `chat-${index}`;
      await graph.upsertNode({
        id,
        label: "conversation",
        type: "message",
        data: {},
        kind: "working",
        userId,
        createdAt: new Date(10 + index),
      });
      await graph.link({ sourceId: id, targetId: "Lighthouse", type: "retrieved-context" });
    }

    await graph.link({ sourceId: "Cyclamen", targetId: "Lighthouse", type: "partner" });

    const recalled = await graph.recall({
      userId,
      kinds: durableKinds,
      text: "Lighthouse",
      order: "newest",
      limit: 2,
    });

    assert.deepEqual(recalled.map((entry) => entry.id), ["Lighthouse", "Cyclamen"]);
    assert.equal(recalled[1]?.metadata?.graphDepth, 1);
    assert.deepEqual(recalled[1]?.metadata?.graphRelatedVia, {
      nodeId: "Lighthouse",
      edgeType: "partner",
    });

    const history = await graph.recall({ userId, kinds: ["working"], order: "newest", limit: 2 });
    assert.deepEqual(history.map((entry) => entry.id), ["chat-5", "chat-4"]);
    assert.deepEqual((await graph.neighbors("chat-0", 1)).map((node) => node.id), ["Lighthouse"]);

    const mixed = await graph.recall({
      userId,
      kinds: ["semantic", "working"],
      text: "Lighthouse",
      limit: 3,
    });
    assert.ok(mixed.some((entry) => entry.kind === "working"));
  });
}

function graphFixture(t: TestContext, maxEdgesPerNode = 100) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());

  const database = provider.scope("identities");
  const graph = new GraphMemory({ database, maxEdgesPerNode, accessBoost: 0 });

  return { graph, database };
}

function graphContext(userId?: string): CapabilityExecutionContext {
  return {
    runId: "run",
    callId: "call",
    userId,
    sessionId: "shared-device",
    startedAt: new Date(),
  };
}

function graphRequest(role: string): GraphWriteInput {
  return {
    nodes: [
      {
        ref: "person",
        type: "people",
        label: "Ada",
        attributes: [{ key: "role", value: role }],
        weight: null,
        factDate: null,
      },
      { ref: "project", type: "project", label: "Atlas", attributes: [], weight: null, factDate: null },
    ],
    edges: [{ sourceRef: "person", targetRef: "project", type: "leads", weight: null }],
  };
}

test("a guest or unidentified caller cannot create entities or update an owner's existing graph", async (t) => {
  const { graph } = graphFixture(t);
  const owner = graphContext("owner");
  assert.equal((await graph.execute(graphRequest("original"), owner)).success, true);

  for (const context of [
    ...[undefined, "", " ", " owner ", "guest", "ANON", "anonymous", "unknown", "plaios-session:42", "a\0b"]
      .map(graphContext),
    { ...owner, metadata: { guest: true } },
    { ...owner, metadata: { anonymous: true } },
    { ...owner, metadata: { userId: "other" } },
    { ...owner, metadata: { ownerId: "other" } },
  ]) {
    const result = await graph.execute(graphRequest("replacement"), context);
    assert.equal(result.success, false);

    if (!result.success) {
      assert.equal(result.error.code, "IDENTITY_REQUIRED");
      assert.equal(result.error.retryable, false);
    }
  }

  assert.equal((await graph.listNodes()).length, 2);
  assert.equal((await graph.listNodes({ type: "people" }))[0]?.data.role, "original");
});

test("identical labels and sessions produce independent nodes and relationships for each user", async (t) => {
  const { graph, database } = graphFixture(t);
  const first = await graph.execute(graphRequest("designer"), graphContext("one"));
  const second = await graph.execute(graphRequest("engineer"), graphContext("two"));
  const updated = await graph.execute(graphRequest("director"), {
    ...graphContext("one"),
    sessionId: "second-device",
  });
  assert.equal(first.success, true);
  assert.equal(second.success, true);
  assert.equal(updated.success, true);
  assert.deepEqual(first.data, updated.data);
  assert.notEqual(first.data.nodes[0]?.id, second.data.nodes[0]?.id);
  assert.notEqual(first.data.edges[0]?.id, second.data.edges[0]?.id);
  assert.equal((await graph.listNodes({ type: "people", userId: "one" }))[0]?.data.role, "director");
  assert.equal((await graph.listNodes({ type: "people", userId: "two" }))[0]?.data.role, "engineer");

  for (const [userId, result] of [["one", first], ["two", second]] as const) {
    const neighbors = await graph.neighbors(result.data.nodes[0]!.id, 3);
    assert.deepEqual(neighbors.map((node) => node.userId), [userId]);
  }

  assert.equal((await database.get("nodes", {})).length, 4);
  assert.equal((await database.get("edges", {})).length, 2);
});

test("session-only mentions and named owners occupy different identity spaces", async (t) => {
  const { graph } = graphFixture(t);
  const owner = await graph.execute(graphRequest("owner"), graphContext("named"));
  assert.equal(owner.success, true);

  await graph.remember({
    id: "anonymous-message",
    kind: "working",
    sessionId: "named",
    createdAt: new Date(),
    content: { people: [{ name: "Ada", role: "session" }] },
  });

  const people = await graph.listNodes({ type: "people" });
  assert.equal(people.length, 2);
  assert.equal(people.find((node) => node.userId === "named")?.data.role, "owner");
  assert.equal(people.find((node) => !node.userId)?.data.role, "session");
  assert.deepEqual((await graph.neighbors("anonymous-message")).map((node) => node.userId), [undefined]);

  const global = { id: "", type: "project", label: "Shared", data: {} };
  const unowned = await graph.upsertNode(global);
  const named = await graph.upsertNode({ ...global, userId: "global" });
  assert.notEqual(unowned.id, named.id);
});

test("protocol updates are scoped by owner, including explicit ids and procedural memory entries", async (t) => {
  const { graph } = graphFixture(t);
  const protocol = {
    id: "",
    type: "protocol",
    label: "Start work",
    kind: "procedural" as const,
    metadata: { namespace: "protocol" },
  };
  const first = await graph.upsertNode({ ...protocol, userId: "one", data: { instruction: "Open notes" } });
  const second = await graph.upsertNode({ ...protocol, userId: "two", data: { instruction: "Open calendar" } });
  assert.notEqual(first.id, second.id);

  const entry = {
    id: "protocol:start-work",
    userId: "one",
    kind: "procedural" as const,
    content: "Open notes",
    createdAt: new Date(),
    metadata: { namespace: "protocol" },
  };
  await graph.remember(entry);

  for (const userId of ["two", undefined]) {
    await assert.rejects(graph.upsertNode({ ...first, userId, data: { instruction: "changed" } }));
    await assert.rejects(graph.remember({ ...entry, userId, content: "changed" }));
    await assert.rejects(graph.remember({ ...entry, id: first.id, userId, content: "changed" }));
    await assert.rejects(graph.upsertNode({ ...first, id: entry.id, userId }));
  }

  await graph.remember({ ...entry, id: "protocol:two:start-work", userId: "two", content: "Open calendar" });
  assert.equal((await graph.get(entry.id))?.content, "Open notes");
  assert.equal((await graph.get("protocol:two:start-work"))?.content, "Open calendar");
  assert.equal((await graph.listNodes({ type: "protocol", userId: "one" }))[0]?.data.instruction, "Open notes");
  assert.equal((await graph.listNodes({ type: "protocol", userId: "two" }))[0]?.data.instruction, "Open calendar");
});

test("foreign endpoints and an existing edge id cannot be used to redirect a relationship", async (t) => {
  const { graph } = graphFixture(t);
  for (const [id, userId] of [["a", "one"], ["b", "one"], ["c", "two"], ["d", "two"]] as const) {
    await graph.upsertNode({ id, userId, type: "topic", label: id, data: {} });
  }

  const edge = { id: "link", sourceId: "a", targetId: "b", type: "related" };
  await graph.link(edge);
  await assert.rejects(graph.link({ sourceId: "a", targetId: "c", type: "related" }));
  await assert.rejects(graph.link({ ...edge, sourceId: "c", targetId: "d" }));
  await graph.link({ ...edge, weight: 0.5 });
  assert.deepEqual((await graph.neighbors("a")).map((node) => node.id), ["b"]);
  assert.deepEqual(await graph.neighbors("c"), []);
});

test("two simultaneous first writes cannot claim the same explicit node for different users", async (t) => {
  const { graph } = graphFixture(t);
  const result = await Promise.allSettled(["one", "two"].map((userId) => graph.remember({
    id: "shared",
    userId,
    kind: "semantic",
    createdAt: new Date(),
    content: userId,
  })));

  assert.equal(result.filter((item) => item.status === "fulfilled").length, 1);
  const stored = await graph.get("shared");
  assert.ok(stored);
  assert.equal(stored.content, stored.userId);
});

test("legacy foreign edges never enter another user's neighborhood or survive deletion beyond the traversal budget", async (t) => {
  const { graph, database } = graphFixture(t, 1);
  for (const [id, userId] of [["a", "one"], ["b", "one"], ["c", "two"]] as const) {
    await graph.upsertNode({ id, userId, type: "topic", label: id, data: {} });
  }

  await database.add("edges", {
    id: "legacy",
    sourceId: "a",
    targetId: "c",
    type: "related",
    weight: 1,
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  assert.deepEqual(await graph.neighbors("a", 3), []);
  await graph.link({ sourceId: "a", targetId: "b", type: "related" });

  await graph.forget("a");
  await graph.upsertNode({ id: "a", userId: "two", type: "topic", label: "new", data: {} });
  assert.deepEqual(await graph.neighbors("a"), []);
  assert.equal((await database.get("edges", {})).length, 0);
});

test("foreign ids in model arguments are rejected before creating any node or edge", async (t) => {
  const { graph, database } = graphFixture(t);
  const input = graphRequest("user");
  const [person, project] = input.nodes;
  const [edge] = input.edges;
  for (const forged of [
    { ...input, userId: "other" },
    { ...input, nodes: [person!, { ...project!, id: "foreign" }] },
    { ...input, nodes: [person!, { ...project!, userId: "other" }] },
    { ...input, edges: [{ ...edge!, id: "foreign" }] },
    { ...input, edges: [{ ...edge!, targetId: "foreign" }] },
  ]) {
    const result = await graph.execute(forged, graphContext("local"));
    assert.equal(result.success, false);

    if (!result.success) assert.equal(result.error.code, "VALIDATION_ERROR");
  }

  assert.equal((await database.get("nodes", {})).length, 0);
});

test("legacy entities survive upgrades without merging sessions and named owners sharing an old key", async (t) => {
  const { graph } = graphFixture(t);
  const oldId = (value: string) =>
    "entity-" + createHash("sha256").update(value + "\0people\0ada").digest("hex").slice(0, 24);
  const base = { label: "Ada", type: "people", data: { previous: "legacy" } };
  await graph.upsertNode({ ...base, id: oldId("one"), userId: "one" });
  await graph.upsertNode({ ...base, id: oldId("two"), sessionId: "two" });

  const named = await graph.execute(graphRequest("first"), graphContext("one"));
  const other = await graph.execute(graphRequest("second"), graphContext("two"));
  assert.equal(named.success, true);
  assert.equal(other.success, true);
  assert.equal(named.data.nodes[0]?.id, oldId("one"));
  assert.notEqual(other.data.nodes[0]?.id, oldId("two"));

  const session = await graph.upsertNode({ ...base, id: "", sessionId: "two", data: { updated: true } });
  assert.equal(session.id, oldId("two"));
  assert.deepEqual(session.data, { previous: "legacy", updated: true });
  assert.deepEqual((await graph.listNodes({ type: "people", userId: "two" }))[0]?.data, { role: "second" });
});

test("node detail ids cannot collide through colons in ids or custom entity types", async (t) => {
  const { graph, database } = graphFixture(t);
  await graph.upsertNode({ id: "a:b", type: "c", label: "first", userId: "one", data: { value: 1 } });
  await graph.upsertNode({ id: "a", type: "b:c", label: "second", userId: "two", data: { value: 2 } });

  const first = await database.get("node_details", { where: { nodeId: "a:b" } });
  const second = await database.get("node_details", { where: { nodeId: "a" } });
  assert.deepEqual(first[0]?.data, { value: 1 });
  assert.deepEqual(second[0]?.data, { value: 2 });
});
