import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { AssetLibraryProvider } from "@plaios/core/domain";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { GraphMemory } from "../src/index.js";

export const ownerId = "alice";
export const namespace = "workspace-art";
export const record = { type: "character", label: "Artemisia", data: { color: "red" } };
export const bytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
export const upload = { bytes, mimeType: "image/png", role: "character_sheet", caption: "Concept" };

export async function fixture(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "plaios-library-"));
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  const database = provider.scope("asset-tests");
  const create = () => new GraphMemory({ database: provider.scope("asset-tests"), ownerId, cwd });
  const graph = create();
  const source: AssetLibraryProvider = graph;
  const library = source.openAssets({ ownerId, namespace });
  const other = source.openAssets({ ownerId, namespace: "other-art" });
  const foreign = source.openAssets({ ownerId: "bob", namespace });

  t.after(async () => {
    await provider.close();
    await rm(cwd, { force: true, recursive: true });
  });

  return { graph, database, create, library, other, foreign };
}
