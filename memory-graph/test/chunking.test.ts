import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { MemoryEntry } from "@plaios/core/domain";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { GraphMemory, type GraphMemoryOptions } from "../src/index.js";
import { splitIntoChunks } from "../src/memory-chunker.js";
import { hybridLexicalScores } from "../src/graph-values.js";
import type { StoredNode } from "../src/internal-types.js";

const owner = "reader";
const story = "Ieri a Halloween ero con la Vale, "
  + "abbiamo ballato e parlato tanto, ".repeat(60)
  + "poi siamo tornati al parcheggio e a casa alle quattro.";
const entry: MemoryEntry = {
  id: "story",
  userId: owner,
  kind: "episodic",
  content: story,
  createdAt: new Date("2026-01-01"),
  factDate: new Date("2025-10-31"),
  metadata: { title: "Halloween", entityLabels: ["Vale", "Ada"] },
};

function fixture(t: TestContext, options: Partial<GraphMemoryOptions> = {}) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const database = provider.scope("chunk-test");
  const graph = new GraphMemory({ database, ...options });
  t.after(() => provider.close());

  return { graph, database };
}

test("long stories keep all their words, including unpunctuated passages and surrogate pairs", () => {
  const parts = splitIntoChunks(story);
  assert.ok(parts.length >= 3);
  assert.ok(parts.every((part) => part.length <= 1_050));
  assert.equal(parts.join(" "), story);

  for (const original of ["x".repeat(4_000), "🌊".repeat(2_000), "a!?.b".repeat(700)]) {
    const pieces = splitIntoChunks(original, 101);
    assert.ok(pieces.every((part) => part.length <= 150 && !/[\uD800-\uDFFF]/u.test(part)));
    assert.equal(pieces.join(""), original);
  }

  assert.throws(() => splitIntoChunks(story, 0), /positive/);
});

test("get keeps the full document and text recall returns its passages with stable IDs and original dates", async (t) => {
  const { graph, database } = fixture(t);
  await graph.remember(entry);
  const original = await graph.get(entry.id);
  const count = splitIntoChunks(story).length;
  assert.equal(original?.content, story);
  assert.equal(original?.metadata?.chunkCount, count);

  const hits = await graph.recall({ userId: owner, text: "parcheggio Halloween", limit: 10 });
  assert.ok(hits.length > 1);
  assert.ok(hits.every((item) => item.id !== entry.id && item.metadata?.chunkOf === entry.id));
  assert.ok(hits.every((item) => item.factDate?.toISOString() === entry.factDate?.toISOString()));
  const first = hits.find((item) => item.metadata?.chunkIndex === 0);
  assert.equal(first?.id, "story#chunk-1");
  assert.equal(first?.metadata?.title, `Halloween (parte 1/${count})`);
  assert.deepEqual(first?.metadata?.people, ["Vale"]);
  assert.deepEqual(hits.find((item) => String(item.content).includes("parcheggio"))?.metadata?.people, []);
  assert.deepEqual(await graph.recall({ userId: "another-reader", text: "parcheggio" }), []);

  await graph.remember(entry);
  assert.equal((await graph.listNodes({ userId: owner })).length, count + 1);
  assert.equal((await database.get("edges", { where: { type: "part-of" } })).length, count);
});

test("rewrites, parent deletion and scoped clear clean up passages beyond traversal limits", async (t) => {
  const { graph, database } = fixture(t, { maxEdgesPerNode: 1, fallbackScanLimit: 1 });
  await graph.remember(entry);
  const original = await graph.get(entry.id);
  assert.ok(original);

  await graph.remember({ ...original, content: "Nuovo testo breve." });
  assert.equal((await graph.get(entry.id))?.metadata?.chunkCount, undefined);
  assert.equal((await graph.listNodes({ userId: owner })).length, 1);
  assert.equal((await database.get("node_details", {})).length, 1);
  assert.equal((await database.get("edges", {})).length, 0);

  await graph.remember(entry);
  await graph.forget(entry.id);
  assert.deepEqual(await graph.listNodes({ userId: owner }), []);

  await graph.remember(entry);
  await graph.remember({ ...entry, userId: "other", id: "other" });
  await graph.remember({ ...entry, id: "unrelated", content: "Second document" });
  await graph.clear({ userId: owner });
  assert.deepEqual(await graph.listNodes({ userId: owner }), []);
  assert.ok((await graph.listNodes({ userId: "other" })).length > 2);
});

test("legacy embedded parents do not consume the text search budget or hide their passages", async (t) => {
  const { graph, database } = fixture(t, { fallbackScanLimit: 1 });
  await graph.listNodes({ userId: owner });

  // The earlier writer embedded both rows, with duplicated chunk metadata in entry and node.
  const parent = { ...entry, metadata: { chunkCount: 2 } };
  const first = {
    ...entry,
    id: "story#chunk-1",
    content: "Un vecchio ricordo del parcheggio",
    metadata: { chunkCount: 2, chunkIndex: 0, chunkOf: "story", title: "Notte (parte 1/2)" },
  };
  for (const item of [parent, first]) {
    await database.add<StoredNode>("nodes", {
      id: item.id,
      type: "memory",
      label: item.content as string,
      data: item.content,
      entry: item,
      metadata: item.metadata,
      embedding: [1, 0],
      userId: owner,
      sessionId: null,
      kind: entry.kind,
      weight: 1,
      accessCount: 4,
      createdAt: entry.createdAt,
      updatedAt: entry.createdAt,
      lastAccessedAt: null,
      weightUpdatedAt: entry.createdAt,
    });
  }
  await graph.associate({ userId: owner, type: "part-of", sourceId: first.id, targetId: parent.id });

  const results = await graph.recall({ userId: owner, text: "parcheggio", reinforce: false });
  assert.deepEqual(results.map(({ id }) => id), [first.id]);
  assert.equal(results[0]?.metadata?.graphAccessCount, 4);
  assert.equal((await graph.get(parent.id))?.content, story);
  await graph.forget(parent.id);
  assert.deepEqual(await graph.listNodes({ userId: owner }), []);
});

test("an occupied child ID cannot be stolen, even before the first document insert", async (t) => {
  const { graph } = fixture(t);
  const occupied = { ...entry, id: "story#chunk-2", userId: "other", content: "Altra memoria" };
  await graph.remember(occupied);
  await assert.rejects(graph.remember(entry), /unavailable/);
  assert.equal(await graph.get(entry.id), undefined);
  assert.equal(await graph.get("story#chunk-1"), undefined);
  assert.equal((await graph.get(occupied.id))?.content, occupied.content);

  await graph.forget(occupied.id);
  await graph.remember(entry);
  await assert.rejects(graph.remember(occupied), /unavailable/);
  await assert.rejects(graph.remember({ ...occupied, userId: owner }), /unavailable/);
});

test("a forged part-of edge cannot make deletion remove an unrelated document", async (t) => {
  const { graph, database } = fixture(t);
  const foreign = { ...entry, userId: "different", id: "story#chunk-999", content: "Unrelated" };
  await graph.remember(entry);
  await graph.remember(foreign);
  await database.add("edges", {
    id: "forged",
    type: "part-of",
    sourceId: foreign.id,
    targetId: entry.id,
    weight: 1,
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await graph.forget(entry.id);
  assert.equal((await graph.get(foreign.id))?.content, foreign.content);
});

test("an inconsistent embedded owner prevents overwriting or deleting an old passage", async (t) => {
  const { graph, database } = fixture(t);
  await graph.remember(entry);
  const id = "story#chunk-1";
  const child = await database.get<StoredNode>("nodes", id);
  assert.ok(child?.entry);
  await database.update("nodes", id, { entry: { ...child.entry, userId: "another" } });

  await assert.rejects(graph.remember(entry), /unavailable/);
  await graph.forget(entry.id);
  assert.ok(await database.get("nodes", id));
});

test("one extraction and one embedding batch serve all passages, working turns stay whole", async (t) => {
  let extractions = 0;
  const batches: string[][] = [];
  const indexed: string[] = [];
  const { graph } = fixture(t, {
    entityExtractor: { extract: async () => { extractions++; return []; } },
    embeddingProvider: {
      embed: async (texts) => {
        batches.push([...texts]);

        return texts.map(() => [1, 0]);
      },
    },
    vectorStore: {
      upsert: async (id) => { indexed.push(id); },
      query: async () => indexed.map((id) => ({ id, score: 1 })),
      remove: async () => {},
    },
  });
  await graph.remember(entry);
  assert.equal(extractions, 1);
  assert.equal(batches.length, 1);
  assert.equal(batches[0]?.length, splitIntoChunks(story).length);
  assert.ok(batches[0]?.every((text) => !text.includes(story)));
  assert.ok(indexed.every((id) => id.startsWith("story#chunk-")));
  const hits = await graph.recall({ text: "parcheggio", userId: owner });
  assert.match(String(hits[0]?.content), /parcheggio/);

  await graph.remember({ ...entry, id: "chat", kind: "working" });
  const turns = await graph.recall({ userId: owner, kinds: ["working"] });
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.content, story);
  assert.equal(turns[0]?.metadata?.chunkCount, undefined);
});

test("Italian elisions, name prefixes, metadata, length and rare terms affect lexical ranking", async (t) => {
  assert.ok(hybridLexicalScores("cosa sai sulla vale?", "Valentina").lexical > 0);
  assert.equal(hybridLexicalScores("Einaudi", "all'Einaudi").exact, 1);
  assert.equal(hybridLexicalScores("AI", "progetto AI").exact, 1);
  assert.equal(hybridLexicalScores("Ada", "serata", "Ada").lexical, 0.5);
  assert.ok(hybridLexicalScores("Ada", "Ada " + "parole ".repeat(500)).lexical < 1);

  const { graph } = fixture(t, { minimumVectorSimilarity: 1 });
  for (let index = 0; index < 10; index++) {
    await graph.remember({
      ...entry,
      id: "common-" + index,
      content: "Sera di festa",
      importance: 500,
      metadata: {},
    });
  }

  await graph.remember({ ...entry, id: "rare", content: "Valentina studia", metadata: {} });
  assert.equal((await graph.recall({ userId: owner, text: "Valentina sera", limit: 1 }))[0]?.id, "rare");
});
