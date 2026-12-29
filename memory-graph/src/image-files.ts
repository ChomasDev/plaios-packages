import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { MAX_IMAGE_UPLOAD_BYTES, MAX_STORED_IMAGE_BYTES, RASTER_EXTENSIONS } from "./image-format.js";
import type { StoredImage } from "./internal-types.js";

const IMAGE_ID = /^image-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ROOT = [".agent-os", "data", "memory-graph", "images"];

export function unavailable(): never {
  throw new Error("Image unavailable");
}

export function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function parseRaster(value: unknown): { bytes: Buffer; mimeType: string } {
  if (typeof value !== "string" || value.length > Math.ceil(MAX_IMAGE_UPLOAD_BYTES / 3) * 4 + 32) unavailable();

  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);

  if (!match) unavailable();

  const bytes = Buffer.from(match[2]!, "base64");
  const mimeType = match[1]!;

  if (bytes.length > MAX_IMAGE_UPLOAD_BYTES || bytes.toString("base64") !== match[2]) unavailable();

  if (!validRaster(bytes, mimeType)) unavailable();

  return { bytes, mimeType };
}

export function validRaster(bytes: Buffer, mimeType: string): boolean {
  if (bytes.length < 14 || bytes.length > MAX_STORED_IMAGE_BYTES) return false;

  switch (mimeType) {
    case "image/png":
      return bytes.length >= 57 && bytes.toString("hex", 0, 8) === "89504e470d0a1a0a"
        && bytes.readUInt32BE(8) === 13 && bytes.toString("latin1", 12, 16) === "IHDR"
        && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0
        && bytes.toString("hex", bytes.length - 12) === "0000000049454e44ae426082";
    case "image/jpeg":
      return bytes.toString("hex", 0, 3) === "ffd8ff" && bytes.readUInt16BE(bytes.length - 2) === 0xffd9
        && bytes.includes(Buffer.from([0xff, 0xda]));
    case "image/gif":
      return /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6)) && bytes.at(-1) === 0x3b
        && bytes.readUInt16LE(6) > 0 && bytes.readUInt16LE(8) > 0;
    case "image/webp":
      return bytes.length >= 25 && bytes.toString("latin1", 0, 4) === "RIFF"
        && bytes.readUInt32LE(4) === bytes.length - 8 && bytes.readUInt32LE(16) <= bytes.length - 20
        && /^WEBPVP8[ LX]$/.test(bytes.toString("latin1", 8, 16));
    default:
      return false;
  }
}

// Match the file convention used by 0.6.3. An ID is never interpreted as a filesystem path.
function directoryName(nodeId: string): string {
  return nodeId.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "_").slice(0, 120) || "_";
}

export function imageFile(nodeId: string, id: string, mimeType: string): string {
  if (!IMAGE_ID.test(id) || !Object.hasOwn(RASTER_EXTENSIONS, mimeType)) unavailable();

  const extension = RASTER_EXTENSIONS[mimeType as keyof typeof RASTER_EXTENSIONS];

  return join(directoryName(nodeId), id + extension);
}

export function validateImageFile(row: StoredImage): void {
  if (row.file !== imageFile(row.nodeId, row.id, row.mimeType)) unavailable();

  if (!Number.isSafeInteger(row.bytes) || row.bytes <= 0 || row.bytes > MAX_STORED_IMAGE_BYTES) unavailable();
}

export class ImageFiles {
  constructor(private readonly cwd: string | undefined) {}

  async write(row: StoredImage, bytes: Buffer): Promise<void> {
    const path = await this.path(row, true);
    const flags = constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY;
    const file = await open(path, flags, 0o600);

    try {
      await this.checkPath(row, path, await file.stat());
      await file.writeFile(bytes);
      await file.sync();
    } catch (error) {
      // Remove only the new inode we opened, even if a directory changed while writing.
      await this.checkPath(row, path, await file.stat());
      await unlink(path);

      throw error;
    } finally {
      await file.close();
    }
  }

  async read(row: StoredImage): Promise<Buffer> {
    const path = await this.existingFile(row);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

    try {
      const current = await file.stat();
      await this.checkPath(row, path, current);

      if (current.size !== row.bytes) unavailable();

      const bytes = Buffer.alloc(row.bytes);
      let position = 0;

      while (position < bytes.length) {
        const { bytesRead } = await file.read(bytes, position, bytes.length - position, position);

        if (!bytesRead) unavailable();

        position += bytesRead;
      }

      if (!validRaster(bytes, row.mimeType)) unavailable();

      if (row.metadata.graphImageSha256 !== undefined && digest(bytes) !== row.metadata.graphImageSha256) unavailable();

      return bytes;
    } finally {
      await file.close();
    }
  }

  async remove(row: StoredImage): Promise<void> {
    await unlink(await this.existingFile(row));
  }

  private async existingFile(row: StoredImage) {
    const path = await this.path(row, false);
    const info = await lstat(path);

    if (!info.isFile() || info.nlink !== 1 || info.size !== row.bytes) unavailable();

    return path;
  }

  private async checkPath(row: StoredImage, path: string, opened: Stats) {
    if (!opened.isFile() || opened.nlink !== 1 || await this.path(row, false) !== path) unavailable();

    const current = await lstat(path);

    if (opened.dev !== current.dev || opened.ino !== current.ino) unavailable();
  }

  private async path(row: StoredImage, create: boolean): Promise<string> {
    if (!this.cwd || !isAbsolute(this.cwd)) unavailable();

    validateImageFile(row);

    const root = await realpath(this.cwd);
    let directory = root;

    for (const part of [...ROOT, directoryName(row.nodeId)]) {
      directory = join(directory, part);

      if (create) {
        try {
          await mkdir(directory, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }

      if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) unavailable();
    }

    return join(root, ...ROOT, row.file);
  }
}
