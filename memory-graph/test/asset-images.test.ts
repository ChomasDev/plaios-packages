import assert from "node:assert/strict";
import test from "node:test";
import type { AssetUpload } from "@plaios/core/domain";
import type { StoredImage, StoredNode } from "../src/internal-types.js";
import { bytes, fixture, namespace, ownerId, record, upload } from "./asset-fixture.js";

test("owner images are byte-only and the library conceals paths, ownership and graph metadata", async (t) => {
  const { graph, database, library, other, foreign } = await fixture(t);
  const item = await library.save(record);
  const metadata = { addedBy: "owner", form: "summer", provider: "demo", model: "sample", jobId: "1", prompt: "blue", shotId: "2" };
  const input = { ...upload, bytes: Uint8Array.from(bytes), metadata };
  const saving = library.attach(item.id, input);
  input.bytes.fill(0);
  input.metadata.model = "mutated";
  const image = await saving;

  assert.deepEqual(Object.keys(image).sort(), ["caption", "createdAt", "id", "metadata", "mimeType", "recordId", "role"]);
  assert.deepEqual(image.metadata, { ...metadata, model: "sample" });
  assert.equal(image.recordId, item.id);
  assert.deepEqual(await library.images(item.id, "unused"), []);
  assert.deepEqual(await library.images(item.id, upload.role), [image]);
  const result = await library.readImage(image.id);
  assert.ok(result);
  assert.deepEqual(result.bytes, Uint8Array.from(bytes));
  assert.equal(result.bytes.buffer.byteLength, bytes.length);

  const stored = await database.get<StoredImage>("node_images", image.id);
  assert.equal(stored?.metadata.namespace, namespace);
  assert.equal(stored?.metadata.ownerId, ownerId);
  assert.ok(stored?.metadata.graphImageSha256);
  assert.doesNotMatch(JSON.stringify(image), /graphImageSha256|namespace|ownerId|nodeId|file|data:/);

  for (const another of [other, foreign]) {
    assert.deepEqual(await another.images(item.id), []);
    assert.equal(await another.readImage(image.id), undefined);
    assert.equal(await another.removeImage(image.id), false);
  }

  assert.equal((await (await graph.microfrontendData()).queries!.images(item.id))[0]?.id, image.id);
  assert.equal(await library.removeImage(image.id), true);
  assert.equal(await library.removeImage(image.id), false);
  assert.equal(await library.readImage(image.id), undefined);
});

test("legacy images without an explicit namespace inherit their record scope, never conflicting metadata", async (t) => {
  const { graph, library, database, create } = await fixture(t);
  const node = await graph.upsertNode({ ...record, id: "legacy", userId: ownerId, metadata: { namespace } });
  const { actions } = await graph.microfrontendData();
  const [image] = await actions!.addImage({ nodeId: node.id, dataUrl: "data:image/png;base64," + bytes.toString("base64") });
  const restored = create().openAssets({ ownerId, namespace });
  const id = image!.id;
  await database.update("node_images", id, {
    metadata: { form: "base", file: "/private/secret", sourceChannel: "internal", url: "https://example.invalid" },
  });

  const previous = await restored.readImage(id);
  assert.deepEqual(previous?.image.metadata, { form: "base" });
  assert.deepEqual(previous?.bytes, Uint8Array.from(bytes));

  for (const metadata of [{ ownerId: "bob" }, { guest: true }, { namespace: "other-art" }]) {
    await database.update("node_images", id, { metadata });
    assert.equal(await library.readImage(id), undefined);
    assert.equal(await library.removeImage(id), false);
    assert.deepEqual(await library.images(node.id), []);
    await assert.rejects(library.remove(node.id));
  }

  await database.update("node_images", id, { metadata: {} });
  await database.update("nodes", node.id, { metadata: { namespace, ownerId: "bob" } });
  assert.deepEqual(await library.list(record.type), []);
  assert.equal(await library.readImage(id), undefined);
  const row = await database.get<StoredNode>("nodes", node.id);
  assert.ok(row);
  await database.update("nodes", node.id, { metadata: { namespace } });
  assert.equal(await library.remove(node.id), true);
  assert.equal(await database.get("node_images", id), undefined);
});

test("attachments reject non-raster, oversized, forged, local and remote inputs before storage", async (t) => {
  const { library, database } = await fixture(t);
  const item = await library.save(record);
  for (const fields of [
    { bytes: "data:image/png;base64,abc" }, { bytes: [1, 2, 3] }, { bytes: new Uint16Array(bytes) },
    { bytes: new Uint8Array() }, { bytes: new Uint8Array(25 * 1024 * 1024 + 1) },
    { bytes: bytes.subarray(0, -1) }, { mimeType: "image/gif" }, { mimeType: "image/svg+xml" },
    { path: "/private/picture.png" }, { url: "https://example.invalid" }, { caption: "file:///tmp/picture.png" },
    { role: "../images" }, { metadata: { ownerId } }, { metadata: { namespace } }, { metadata: { graphImageSha256: "1" } },
    { metadata: { prompt: "images/private.png" } }, { metadata: { addedBy: { userId: "bob" } } },
  ]) await assert.rejects(library.attach(item.id, { ...upload, ...fields } as AssetUpload), /Asset unavailable/);

  assert.deepEqual(await database.get("node_images", {}), []);
});

test("invalid legacy files never expose storage details or strings in the MIME field", async (t) => {
  const { database, library } = await fixture(t);
  const item = await library.save(record);
  const image = await library.attach(item.id, upload);
  await database.update("node_images", image.id, { file: "/tmp/private/file.png", mimeType: "file:///tmp/private" });

  await assert.rejects(library.readImage(image.id), { message: "Asset unavailable" });
  await assert.rejects(library.images(item.id), { message: "Asset unavailable" });
  await assert.rejects(library.removeImage(image.id), { message: "Asset unavailable" });
  assert.ok(await database.get("node_images", image.id));
});

test("application annotations are bounded strings and separate from private storage fields", async (t) => {
  const { database, library } = await fixture(t);
  const item = await library.save(record);
  const fields = Object.fromEntries(Array.from({ length: 31 }, (_, i) => ["tag-" + i, "value"]));
  const metadata = { ...fields, ["a".repeat(64)]: "b".repeat(16_384) };
  const attached = await library.attach(item.id, { ...upload, metadata });
  assert.deepEqual(attached.metadata, metadata);

  const row = await database.get<StoredImage>("node_images", attached.id);
  assert.ok(row);
  await database.update("node_images", row.id, {
    metadata: { ...row.metadata, privateStorageNote: "private", model: "internal" },
  });
  assert.deepEqual((await library.readImage(attached.id))?.image.metadata, metadata);

  for (const extra of [
    { ...metadata, extra: "too many" }, { ["X".repeat(65)]: "long key" }, { color: "x".repeat(16_385) },
    { origin: "owner" }, { user_id: "bob" }, { "owner-id": "bob" }, { isGuest: "false" }, { sourceChannel: "private" },
    { key: true }, { session: "other" }, { caption: "override" }, { accessToken: "private" }, { file: "photo" },
  ]) await assert.rejects(library.attach(item.id, { ...upload, metadata: extra }), /Asset unavailable/);
  assert.equal((await library.images(item.id)).length, 1);
});
