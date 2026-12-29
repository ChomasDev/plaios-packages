import { randomUUID } from "node:crypto";
import type { Database } from "@plaios/core/domain";
import { protectedRecord } from "./asset-values.js";
import { belongsTo, isRecord, validIdentity } from "./graph-values.js";
import type { GraphImageActions, GraphImageDto, ImageFields } from "./graph-view-model.js";
import { digest, imageFile, ImageFiles, parseRaster, unavailable, validRaster } from "./image-files.js";
import { TABLES, type StoredImage, type StoredNode } from "./internal-types.js";

type NewImage = Parameters<GraphImageActions["addImage"]>[0];
type ImagePatch = Parameters<GraphImageActions["updateImage"]>[0];

function fields(input: ImageFields, current?: StoredImage) {
  const role = input.role === undefined && current ? current.role : input.role ?? "reference";
  const caption = input.caption === undefined && current ? current.caption : input.caption ?? "";

  if (typeof role !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(role)) unavailable();

  if (typeof caption !== "string" || caption.length > 500) unavailable();

  return { caption: caption.trim(), role };
}

export function matchesImage(row: StoredImage, node: StoredNode): boolean {
  if (row.nodeId !== node.id || !isRecord(row.metadata) || !validIdentity(node.userId, row.metadata)) return false;

  return !protectedRecord(node) || row.metadata.namespace === undefined || row.metadata.namespace === node.metadata.namespace;
}

function card(row: StoredImage): GraphImageDto {
  const { id, nodeId, role, caption, mimeType, bytes, createdAt } = row;

  return { id, nodeId, role, caption, mimeType, bytes, createdAt: createdAt.toISOString() };
}

/** Internal only. Every operation runs inside the same namespace queue as graph writes. */
export class GraphImages {
  private readonly files: ImageFiles;

  constructor(
    private readonly database: Database,
    cwd: string | undefined,
    private readonly now: () => Date,
  ) {
    this.files = new ImageFiles(cwd);
  }

  async list(nodeId: string, owner: string): Promise<GraphImageDto[]> {
    const node = await this.requireNode(nodeId, owner);
    const rows = await this.rows(nodeId);

    return rows.filter((row) => matchesImage(row, node)).map(card);
  }

  async read(id: string, owner: string): Promise<string> {
    const row = await this.requireImage(id, owner);
    const bytes = await this.files.read(row);

    return "data:" + row.mimeType + ";base64," + bytes.toString("base64");
  }

  async add(input: NewImage, owner: string) {
    if (!isRecord(input) || Object.keys(input).some((key) => !["nodeId", "dataUrl", "role", "caption"].includes(key))) unavailable();

    const { nodeId, dataUrl } = input;
    const { bytes, mimeType } = parseRaster(dataUrl);
    await this.storeBytes(nodeId, owner, input, bytes, mimeType);

    return this.list(nodeId, owner);
  }

  async storeBytes(
    nodeId: string,
    owner: string,
    input: ImageFields,
    bytes: Buffer,
    mimeType: string,
    metadata: Record<string, unknown> = {},
  ): Promise<StoredImage> {
    const attributes = fields(input);
    await this.requireNode(nodeId, owner);

    if (!validRaster(bytes, mimeType)) unavailable();

    const id = "image-" + randomUUID();
    const row: StoredImage = {
      id,
      nodeId,
      file: imageFile(nodeId, id, mimeType),
      bytes: bytes.length,
      mimeType,
      ...attributes,
      source: "upload",
      metadata: { ...metadata, ownerId: owner, graphImageSha256: digest(bytes) },
      createdAt: this.now(),
    };

    await this.files.write(row, bytes);

    try {
      await this.database.add(TABLES.images, row);
    } catch (error) {
      await this.files.remove(row);
      throw error;
    }

    return row;
  }

  byId(id: string) {
    return this.database.get<StoredImage>(TABLES.images, id);
  }

  async bytes(row: StoredImage): Promise<Uint8Array> {
    return Uint8Array.from(await this.files.read(row));
  }

  async update(input: ImagePatch, owner: string) {
    if (!isRecord(input) || Object.keys(input).some((key) => !["id", "role", "caption"].includes(key))) unavailable();

    const row = await this.requireImage(input.id, owner);
    const next = { ...row, ...fields(input, row) };
    await this.database.set(TABLES.images, row.id, next);

    return this.list(row.nodeId, owner);
  }

  async remove(id: string, owner: string) {
    const row = await this.requireImage(id, owner);
    await this.deleteRows([row]);

    return this.list(row.nodeId, owner);
  }

  async requireUnattached(nodeId: string) {
    const rows = await this.database.get(TABLES.images, { where: { nodeId }, limit: 1 });

    if (rows.length) unavailable();
  }

  async removeForNodes(ids: Iterable<string>) {
    const targets: StoredImage[] = [];

    for (const nodeId of ids) {
      const rows = await this.rows(nodeId);

      if (!rows.length) continue;

      const node = await this.database.get<StoredNode>(TABLES.nodes, nodeId);

      if (!node?.userId || !belongsTo(node, node.userId)) unavailable();

      for (const row of rows) {
        if (!matchesImage(row, node)) unavailable();

        targets.push(row);
      }
    }

    await this.deleteRows(targets);
  }

  async clear() {
    const rows = await this.database.get<StoredImage>(TABLES.images, {});

    await this.removeForNodes(new Set(rows.map((row) => row.nodeId)));
  }

  rows(nodeId: string) {
    return this.database.get<StoredImage>(TABLES.images, {
      where: { nodeId },
      orderBy: [{ field: "createdAt", direction: "asc" }],
    });
  }

  private async requireNode(nodeId: string, owner: string) {
    if (typeof nodeId !== "string" || !nodeId.trim()) unavailable();

    const node = await this.database.get<StoredNode>(TABLES.nodes, nodeId);

    if (!node || node.id !== nodeId || !belongsTo(node, owner)) unavailable();

    return node;
  }

  private async requireImage(id: string, owner: string) {
    if (typeof id !== "string" || !id.trim()) unavailable();

    const row = await this.byId(id);

    if (!row || row.id !== id) unavailable();

    const node = await this.requireNode(row.nodeId, owner);

    if (!matchesImage(row, node)) unavailable();

    return row;
  }

  private async deleteRows(rows: StoredImage[]) {
    // Validate the entire selection before deleting any file. Keep only metadata in memory.
    for (const row of rows) await this.files.read(row);

    const detached = new Set<StoredImage>();

    try {
      for (const row of rows) {
        if (await this.database.delete(TABLES.images, row.id) !== 1) unavailable();

        detached.add(row);
      }

      for (const row of rows) {
        await this.files.remove(row);
        detached.delete(row);
      }
    } catch (error) {
      for (const row of detached) await this.database.add(TABLES.images, row);

      throw error;
    }
  }
}
