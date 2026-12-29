import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, link, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Database } from "@plaios/core/domain";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { GraphMemory } from "../src/index.js";
import type { StoredImage } from "../src/internal-types.js";

const ownerId = "owner";
const nodeId = "character";
const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const bytes = Buffer.from(dataUrl.split(",")[1]!, "base64");
const image = { nodeId, dataUrl, role: "character_sheet", caption: "Concept" };

async function setup(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "plaios-image-test-"));
  const directory = join(cwd, ".agent-os", "data", "memory-graph", "images");
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const database = provider.scope("images");
  t.after(async () => {
    await provider.close();
    await rm(cwd, { force: true, recursive: true });
  });

  // Independent description of the installed 0.6.3 table. Existing rows must survive initialization.
  await database.init({ tables: { node_images: {
    primaryKey: "id",
    columns: {
      id: { type: "string", required: true },
      nodeId: { type: "string", required: true },
      file: { type: "string", required: true },
      mimeType: { type: "string", required: true },
      bytes: { type: "number", required: true, default: 0 },
      caption: { type: "string", required: true, default: "" },
      role: { type: "string", required: true, default: "reference" },
      source: { type: "string", required: true, default: "upload" },
      metadata: { type: "json", required: true, default: {} },
      createdAt: { type: "datetime", required: true },
    },
    indexes: [{ columns: ["nodeId", "role"] }],
  } } });

  const previous = new GraphMemory({ database });
  for (const [id, userId] of [[nodeId, ownerId], ["another", "different"]] as const) {
    await previous.upsertNode({ id, userId, type: "character", label: id, data: {} });
  }

  const graph = new GraphMemory({ database, ownerId, cwd });
  const { queries, actions } = await graph.microfrontendData();
  assert.ok(queries && actions);

  return { database, cwd, directory, graph, actions, queries };
}

async function legacy(database: Database, directory: string, id = nodeId) {
  const key = "image-" + randomUUID();
  const file = id + "/" + key + ".png";
  await mkdir(join(directory, id), { recursive: true });
  await writeFile(join(directory, file), bytes);

  return database.add<StoredImage>("node_images", {
    id: key,
    nodeId: id,
    file,
    bytes: bytes.length,
    mimeType: "image/png",
    role: "reference",
    caption: "Legacy",
    source: "generated",
    metadata: { sourceChannel: "private-channel" },
    createdAt: new Date("2026-01-03T00:00:00Z"),
  });
}

test("0.6.3 images survive restart, metadata edits and owner-only rendering", async (t) => {
  const { database, cwd, directory, graph } = await setup(t);
  const old = await legacy(database, directory);
  const { actions, queries } = await new GraphMemory({ database, cwd, ownerId }).microfrontendData();
  assert.ok(actions && queries);
  const cards = await queries.images(nodeId);
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.id, old.id);
  assert.doesNotMatch(JSON.stringify(cards), /file|sourceChannel|private-channel|base64|generated/);
  assert.equal(await queries.image(old.id), dataUrl);

  const changed = await actions.updateImage({ id: old.id, role: "alt_form", caption: "Revised" });
  assert.equal(changed[0]?.caption, "Revised");
  assert.equal(changed[0]?.role, "alt_form");
  assert.deepEqual((await database.get("node_images", old.id))?.metadata, old.metadata);
  assert.deepEqual(await readFile(join(directory, old.file)), bytes);
  assert.doesNotMatch(JSON.stringify(await graph.get(nodeId)), /Revised|graphImages/);
  assert.doesNotMatch(JSON.stringify(await graph.recall({ userId: ownerId })), /Revised|graphImages/);

  await actions.removeImage(old.id);
  assert.deepEqual(await queries.images(nodeId), []);
  await assert.rejects(access(join(directory, old.file)));
});

test("only owner-bound cards are accessible, including on clear and stale IDs", async (t) => {
  const { database, directory, actions, queries, graph, cwd } = await setup(t);
  const other = await legacy(database, directory, "another");
  const [stored] = await actions.addImage(image);
  assert.ok(stored);
  assert.equal(await queries.image(stored.id), dataUrl);
  const row = await database.get<StoredImage>("node_images", stored.id);
  assert.ok(row);
  assert.equal(row.metadata.ownerId, ownerId);
  assert.ok(row.metadata.graphImageSha256);

  for (const request of [
    () => queries.images("another"),
    () => queries.image(other.id),
    () => actions.updateImage({ id: other.id, caption: "X" }),
    () => actions.removeImage(other.id),
    () => actions.addImage({ ...image, nodeId: "another" }),
  ]) await assert.rejects(request, /unavailable/);

  const ownerless = await new GraphMemory({ database, cwd }).microfrontendData();
  assert.equal(ownerless.queries, undefined);
  assert.equal(ownerless.actions, undefined);

  await actions.clear();
  await assert.rejects(access(join(directory, row.file)));
  assert.deepEqual(await readFile(join(directory, other.file)), bytes);
  assert.deepEqual(await database.get("node_images", other.id), other);
  await graph.remember({ id: nodeId, userId: "different", kind: "semantic", content: "Later", createdAt: new Date() });
  await assert.rejects(queries.image(stored.id), /unavailable/);
  await assert.rejects(actions.addImage(image), /unavailable/);
});

test("remote sources, paths, forged ownership, invalid rasters and excessive payloads are rejected", async (t) => {
  const { actions, database } = await setup(t);

  for (const invalid of [
    { source: "https://example.invalid/x.png" },
    { source: "upload:id" },
    { source: "attachment:1" },
    { file: "photo" },
    { ownerId: "different" },
    { metadata: { role: "reference" } },
    { role: "../other" },
    { caption: "x".repeat(501) },
    { dataUrl: "file:///tmp/x.png" },
    { dataUrl: "data:image/svg+xml;base64,ZW1wdHk=" },
    { dataUrl: dataUrl.replace("png", "jpeg") },
    { dataUrl: dataUrl.slice(0, -4) },
    { dataUrl: dataUrl + "*" },
    { dataUrl: "data:image/png;base64," + Buffer.alloc(700 * 1024 + 1).toString("base64") },
  ]) await assert.rejects(actions.addImage({ ...image, ...invalid }));

  assert.deepEqual(await database.get("node_images", {}), []);
});

test("moving an intermediate folder outside the root via symlink blocks reads, writes and deletion", async (t) => {
  const { actions, queries, directory, cwd, database } = await setup(t);
  const old = await legacy(database, directory);
  const moved = join(cwd, "elsewhere");
  await rename(directory, moved);
  await symlink(moved, directory, "dir");

  await assert.rejects(queries.image(old.id), /unavailable/);
  await assert.rejects(actions.addImage(image), /unavailable/);
  await assert.rejects(actions.forget(nodeId), /unavailable/);
  assert.deepEqual(await readFile(join(moved, old.file)), bytes);
  assert.equal((await readdir(join(moved, nodeId))).length, 1);
  assert.ok(await database.get("nodes", nodeId));
  assert.deepEqual(await database.get("node_images", old.id), old);
});

test("linked files, forged paths and modified image bytes are never served or erased", async (t) => {
  const { database, directory, cwd, actions, queries } = await setup(t);
  const [card] = await actions.addImage(image);
  const row = await database.get<StoredImage>("node_images", card!.id);
  assert.ok(row);
  const actual = join(directory, row.file);
  const saved = join(cwd, "saved.png");
  await rename(actual, saved);

  for (const makeLink of [symlink, link]) {
    await makeLink(saved, actual);
    await assert.rejects(queries.image(row.id), /unavailable/);
    await assert.rejects(actions.removeImage(row.id), /unavailable/);
    assert.deepEqual(await readFile(saved), bytes);
    await rm(actual);
  }

  const edited = Buffer.from(bytes);
  edited[25] = edited[25]! ^ 1;
  await writeFile(actual, edited);
  await assert.rejects(queries.image(row.id), /unavailable/);
  await writeFile(actual, bytes);

  for (const file of [saved, "../saved.png", "another/" + row.id + ".png"]) {
    await database.update("node_images", row.id, { file });
    await assert.rejects(queries.image(row.id), /unavailable/);
    await assert.rejects(actions.removeImage(row.id), /unavailable/);
    assert.deepEqual(await readFile(saved), bytes);
  }
  assert.ok(await database.get("node_images", row.id));
});

test("failed database writes leave neither orphaned files nor missing attachments", async (t) => {
  const { database, actions, directory, queries } = await setup(t);
  const add = database.add.bind(database);
  const remove = database.delete.bind(database);
  database.add = async () => { throw new Error("storage detail"); };
  await assert.rejects(actions.addImage(image), { message: "Image unavailable" });
  assert.deepEqual(await readdir(join(directory, nodeId)), []);

  database.add = add;
  const [created] = await actions.addImage(image);
  assert.ok(created);
  database.delete = async () => { throw new Error("storage detail"); };
  await assert.rejects(actions.removeImage(created.id), { message: "Image unavailable" });
  database.delete = remove;
  assert.equal(await queries.image(created.id), dataUrl);
});

test("orphaned rows and conflicting owner metadata are quarantined on reads and deletion", async (t) => {
  const { graph, database, actions, queries, directory } = await setup(t);
  const row = await legacy(database, directory);
  await database.update("node_images", row.id, { metadata: { ownerId: "different" } });
  assert.deepEqual(await queries.images(nodeId), []);
  await assert.rejects(queries.image(row.id), /unavailable/);
  await assert.rejects(actions.updateImage({ id: row.id, caption: "No" }), /unavailable/);
  await assert.rejects(actions.forget(nodeId), /unavailable/);
  assert.ok(await database.get("nodes", nodeId));

  await database.delete("nodes", nodeId);
  await assert.rejects(graph.upsertNode({ id: nodeId, label: "New", type: "topic", userId: ownerId, data: {} }));
  assert.equal(await database.get("nodes", nodeId), undefined);
  assert.deepEqual(await readFile(join(directory, row.file)), bytes);
});

test("an invalid second file stops node removal before a valid first file is lost", async (t) => {
  const { queries, actions, database, directory } = await setup(t);
  const first = await legacy(database, directory);
  const second = await legacy(database, directory);
  await database.update("node_images", second.id, { bytes: 26 * 1024 * 1024 });
  await assert.rejects(actions.forget(nodeId), /unavailable/);
  assert.equal(await queries.image(first.id), dataUrl);
  assert.deepEqual(await readFile(join(directory, second.file)), bytes);
  assert.ok(await database.get("nodes", nodeId));
});

test("the legacy tool image field cannot silently discard attachments", async (t) => {
  const { graph, database } = await setup(t);
  const input = {
    nodes: [{
      ref: "reference",
      type: "people",
      label: "New name",
      attributes: [],
      factDate: null,
      weight: null,
      images: [{ source: "attachment:1", role: null, caption: null }],
    }],
    edges: [],
  };
  const result = await graph.execute(input, {
    runId: "run", callId: "call", userId: ownerId, sessionId: "session", startedAt: new Date(),
  });
  assert.equal(result.success, false);
  assert.equal(result.error.code, "VALIDATION_ERROR");
  assert.deepEqual(await database.get("nodes", { where: { type: "people" } }), []);
});

test("a cold restart finds 0.6.3 rows and preserves files when there is no trusted path", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "plaios-graph-restart-"));
  const directory = join(cwd, ".agent-os", "data", "memory-graph", "images");
  const databasePath = join(cwd, "db.sqlite");
  t.after(() => rm(cwd, { force: true, recursive: true }));

  const before = new SQLiteDatabaseProvider({ databasePath });
  const database = before.scope("graph");
  const writer = new GraphMemory({ database, ownerId });
  await writer.upsertNode({ id: nodeId, label: "Character", type: "character", userId: ownerId, data: {} });
  const row = await legacy(database, directory);
  await before.close();

  const after = new SQLiteDatabaseProvider({ databasePath });
  t.after(() => after.close());
  const scope = after.scope("graph");
  const missing = new GraphMemory({ database: scope, ownerId });
  await assert.rejects(missing.forget(nodeId), /unavailable/);
  assert.deepEqual(await readFile(join(directory, row.file)), bytes);

  const reader = new GraphMemory({ database: scope, ownerId, cwd });
  const bridge = await reader.microfrontendData();
  assert.equal(await bridge.queries?.image(row.id), dataUrl);
  await reader.forget(nodeId);
  assert.equal(await scope.get("node_images", row.id), undefined);
  await assert.rejects(access(join(directory, row.file)));
});

test("rewriting a parent cannot silently erase or reassign a passage's image", async (t) => {
  const { graph, actions, queries } = await setup(t);
  const entry = {
    id: "document",
    kind: "semantic" as const,
    userId: ownerId,
    content: "Faro sulla costa. ".repeat(120),
    createdAt: new Date(),
  };
  await graph.remember(entry);
  const passage = entry.id + "#chunk-1";
  const [stored] = await actions.addImage({ ...image, nodeId: passage });
  assert.ok(stored);

  await graph.remember(entry);

  for (const content of ["Short", "Altro testo. ".repeat(140)]) {
    await assert.rejects(graph.remember({ ...entry, content }), /unavailable/);
    assert.equal((await graph.get(entry.id))?.content, entry.content);
    assert.equal(await queries.image(stored.id), dataUrl);
  }

  await actions.forget(entry.id);
  await assert.rejects(queries.image(stored.id), /unavailable/);
});

test("clearing an owner preflights every node, leaving valid files attached if another node is corrupt", async (t) => {
  const { database, directory, actions, queries, graph } = await setup(t);
  await graph.upsertNode({ id: "broken", type: "project", label: "Broken", data: {}, userId: ownerId });
  const first = await legacy(database, directory);
  const second = await legacy(database, directory, "broken");
  await database.update("node_images", second.id, { bytes: bytes.length + 1 });
  await assert.rejects(actions.clear(), /unavailable/);
  assert.equal(await queries.image(first.id), dataUrl);
  assert.ok(await database.get("nodes", "broken"));
});

test("cards cannot overwrite hidden metadata or file paths during an edit", async (t) => {
  const { database, directory, actions } = await setup(t);
  const old = await legacy(database, directory);

  for (const extra of [{ nodeId: "another" }, { file: "new" }, { ownerId: "different" }, { metadata: { expose: true } }]) {
    await assert.rejects(actions.updateImage({ id: old.id, caption: "No", ...extra }), /unavailable/);
  }

  assert.deepEqual(await database.get("node_images", old.id), old);
});

test("the private bridge round-trips the four supported raster formats", async (t) => {
  const { actions, queries } = await setup(t);
  const samples = [
    dataUrl,
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
    "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
    "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=",
  ];

  for (const sample of samples) {
    const [card] = await actions.addImage({ nodeId, dataUrl: sample });
    assert.ok(card);
    assert.equal(card.role, "reference");
    assert.equal(await queries.image(card.id), sample);
    assert.deepEqual(await actions.removeImage(card.id), []);
  }
});
