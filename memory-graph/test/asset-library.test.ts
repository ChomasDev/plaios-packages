import assert from "node:assert/strict";
import test from "node:test";
import type { Memory } from "@plaios/core/domain";
import { fixture, namespace, ownerId, record, upload } from "./asset-fixture.js";

test("only explicit owner and library scopes expose the frozen asset contract", async (t) => {
  const { graph, library } = await fixture(t);

  for (const ownerId of ["", " alice", "anonymous", "guest", "plaios-session:test", "id\0"]) {
    assert.throws(() => graph.openAssets({ ownerId, namespace }));
  }

  for (const namespace of [
    "", "a:b", "Bad", "x".repeat(64), "user-memory", "protocol", "chat-history",
    "night-reflection", "host", "plaios-chat",
  ]) assert.throws(() => graph.openAssets({ ownerId, namespace }));

  assert.ok(Object.isFrozen(library));
  assert.deepEqual(Object.keys(library).sort(), [
    "attach", "images", "link", "linkNamed", "list", "readImage", "remove", "removeImage", "save",
  ]);
});

test("records with equal labels are independent, recallable and visible in the owner graph", async (t) => {
  const { library, other, foreign, graph, create } = await fixture(t);
  const generic = await graph.upsertNode({ ...record, id: "", userId: ownerId });
  const first = await library.save(record);
  const second = await other.save(record);
  const third = await foreign.save(record);
  const place = await library.save({ ...record, type: "location" });

  assert.equal(new Set([first.id, second.id, third.id, generic.id, place.id]).size, 5);
  assert.deepEqual(await library.list(record.type), [first]);
  assert.deepEqual(await foreign.list(record.type), [third]);
  assert.deepEqual(Object.keys(first).sort(), ["data", "id", "label", "type"]);

  const reopened = create().openAssets({ ownerId, namespace });
  const update = await reopened.save({ ...record, data: { age: 31, note: { tags: ["Italian"] } } });
  assert.equal(update.id, first.id);
  assert.deepEqual(update.data, { ...record.data, age: 31, note: { tags: ["Italian"] } });
  assert.deepEqual((await other.list(record.type))[0], second);
  assert.deepEqual((await foreign.list(record.type))[0], third);

  await library.link(first.id, place.id, "visits");
  const hits = await graph.recall({ userId: ownerId, text: record.label, kinds: ["semantic"] });
  assert.ok(hits.some(({ id }) => id === first.id));
  assert.ok(!hits.some(({ id }) => id === third.id));
  const snapshot = await graph.microfrontendData();
  assert.ok(snapshot.nodes.some(({ id }) => id === first.id));
  assert.ok(!snapshot.nodes.some(({ id }) => id === third.id));
  assert.ok(snapshot.edges.some(({ sourceId, targetId }) => sourceId === first.id && targetId === place.id));

  for (const id of [second.id, third.id, generic.id, "new-external-id"]) {
    await assert.rejects(library.save({ ...record, id }));
    await assert.rejects(library.link(first.id, id, "knows"));
    await assert.rejects(library.link(id, first.id, "knows"));
    await assert.rejects(library.attach(id, upload));
    assert.equal(await library.remove(id), false);
  }
});

test("legacy entities cannot be reassigned, rewritten by generic mentions or erased through Memory", async (t) => {
  const { graph, library, create } = await fixture(t);
  const legacy = await graph.upsertNode({ ...record, id: "", userId: ownerId, metadata: { namespace } });
  const memory: Memory = graph;
  const input = {
    id: legacy.id, userId: ownerId, content: "Ordinary memory", createdAt: new Date(), kind: "semantic" as const,
  };

  assert.equal((await library.save({ ...record, data: { age: 31 } })).id, legacy.id);
  await assert.rejects(memory.remember(input));
  await assert.rejects(memory.remember({ ...input, id: "fake", metadata: { namespace } }));
  await assert.rejects(graph.upsertNode({ ...legacy, metadata: { namespace: "other-art" } }));
  const generic = await graph.upsertNode({ ...record, id: "", userId: ownerId, data: { color: "blue" } });
  assert.notEqual(generic.id, legacy.id);
  assert.equal(await memory.forget(legacy.id), false);
  assert.equal(await memory.clear({ userId: ownerId, metadata: { namespace } }), 0);
  assert.equal(await memory.clear({ userId: ownerId }), 1);
  assert.equal(await create().clear(), 0);
  assert.equal((await library.list(record.type))[0]?.data.color, "red");

  const actions = (await graph.microfrontendData()).actions!;
  await actions.forget(legacy.id);
  assert.deepEqual(await library.list(record.type), []);
});

test("named links are private, unambiguous and limited to matching generic owner entities", async (t) => {
  const { graph, library, other, database } = await fixture(t);
  const source = await library.save(record);
  const candidate = { type: "people", label: "Ada", data: {} };
  await other.save(candidate);
  await graph.upsertNode({ ...candidate, id: "guest" });
  await graph.upsertNode({ ...candidate, id: "foreign", userId: "bob" });
  const link = () => library.linkNamed(source.id, " ada ", ["people", "person"], "based-on");
  assert.equal(await link(), false);
  await graph.upsertNode({ ...candidate, id: "one", userId: ownerId });
  assert.equal(await library.linkNamed(source.id, "Ada", ["location"], "based-on"), false);
  assert.equal(await link(), true);
  await graph.upsertNode({ ...candidate, id: "two", type: "person", userId: ownerId });
  assert.equal(await link(), false);

  const edges = await database.get("edges", {});
  assert.equal(edges.length, 1);
  assert.equal(edges[0]?.targetId, "one");
  assert.equal(edges[0]?.sourceId, source.id);
});

test("generic writes never adopt namespaced entries or change a protected relationship", async (t) => {
  const { graph, library, other, create } = await fixture(t);
  const a = await library.save(record);
  const b = await other.save(record);
  const edge = { userId: ownerId, sourceId: a.id, targetId: b.id, type: "references" };
  const host = create();
  const entry = {
    id: "ordinary", kind: "working" as const, content: "Ordinary note", createdAt: new Date(), userId: ownerId,
  };

  await host.remember({ ...entry, metadata: { namespace } });
  assert.deepEqual(await library.list(record.type), [a]);
  assert.deepEqual(await library.list("memory"), []);
  await assert.rejects(library.attach(entry.id, upload));
  await assert.rejects(graph.associate(edge));
  await assert.rejects(graph.associate({ ...edge, sourceId: entry.id, metadata: { namespace } }));
  await assert.rejects(graph.associate({ ...edge, sourceId: entry.id, type: "retrieved-context" }));
  await host.remember({ ...entry, metadata: { namespace: "chat-history" } });
  await host.associate({ ...edge, sourceId: entry.id, type: "retrieved-context", metadata: { rank: 0 } });

  const snapshot = await graph.microfrontendData();
  assert.equal(snapshot.edges.length, 1);
  assert.equal(snapshot.edges[0]?.targetId, b.id);
  await snapshot.actions!.clear();
  assert.deepEqual(await library.list(record.type), []);
  assert.deepEqual(await other.list(record.type), []);
});

test("record snapshots merge concurrent saves and cannot retain a stale grant across reassignment", async (t) => {
  const { graph, library, create, foreign } = await fixture(t);
  const scope = { ownerId, namespace };
  const host = create();
  const second = host.openAssets(scope);
  scope.ownerId = "bob";
  const request = { ...record, data: { profile: { eyes: "blue" } } };
  const initial = library.save(request);
  request.data.profile.eyes = "red";
  const next = second.save({ ...record, data: { age: 30 } });
  const [a, b] = await Promise.all([initial, next]);
  assert.equal(a.id, b.id);
  assert.deepEqual(b.data, { profile: { eyes: "blue" }, age: 30 });

  const actions = (await graph.microfrontendData()).actions!;
  const removing = actions.forget(a.id);
  const replacing = graph.upsertNode({ ...record, id: a.id, userId: "bob", metadata: { namespace } });
  const stale = assert.rejects(second.save(a), /Asset unavailable/);
  const attaching = assert.rejects(second.attach(a.id, upload), /Asset unavailable/);
  const removingAgain = second.remove(a.id);
  await Promise.all([removing, replacing, stale, attaching]);
  assert.equal(await removingAgain, false);
  assert.deepEqual(await second.list(record.type), []);
  assert.deepEqual((await foreign.list(record.type))[0]?.data, record.data);
  assert.deepEqual(await foreign.images(a.id), []);
});

test("provider IDs, ordinary fields and nested legacy records cannot inject privileged fields", async (t) => {
  const { graph, library } = await fixture(t);
  const item = await library.save(record);

  await assert.rejects(library.save({ ...item, type: "episode" }));
  await assert.rejects(library.save({ ...item, label: "Renamed" }));
  for (const data of [
    { ownerId: "bob" }, { guest: false }, { nested: [{ namespace }] }, { graphImageSha256: "x" },
    { filePath: "file" }, { summary: "file:///private/file" }, { nested: { picture: "images/private.png" } },
    { notes: new Date() }, { metadata: { userId: "bob" } }, JSON.parse('{"__proto__":{"userId":"bob"}}'),
  ]) await assert.rejects(library.save({ ...item, data }), /Asset unavailable/);

  await graph.upsertNode({
    ...record, id: "historic", label: "Historic", metadata: { namespace }, userId: ownerId,
    data: { description: "Kept", file: "photo.webp", links: ["kept", "https://example.invalid"], userId: ownerId },
  });
  const rows = await library.list(record.type);
  assert.deepEqual(rows.find(({ id }) => id === item.id), item);
  assert.deepEqual(rows.find(({ id }) => id === "historic")?.data, { description: "Kept", links: ["kept"] });
});

test("a legacy collision keeps the generic ID after the collection record is removed", async (t) => {
  const { graph, library } = await fixture(t);
  const old = await graph.upsertNode({ ...record, id: "", userId: ownerId, metadata: { namespace } });
  await graph.remember({
    id: "ordinary", kind: "semantic", userId: ownerId, createdAt: new Date(), content: "Ordinary",
    metadata: { entities: [{ type: record.type, name: record.label, data: { color: "blue" } }] },
  });

  const generic = (await graph.listNodes({ type: record.type, userId: ownerId })).find((row) => row.id !== old.id);
  assert.ok(generic);
  assert.equal(generic.data.color, "blue");
  assert.equal((await library.list(record.type))[0]?.data.color, "red");
  assert.equal(await library.remove(old.id), true);
  const next = await graph.upsertNode({ ...record, id: "", userId: ownerId });
  assert.equal(next.id, generic.id);
});
