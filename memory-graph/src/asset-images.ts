import { isUint8Array } from "node:util/types";
import type { AssetImage, AssetLibrary } from "@plaios/core/domain";
import { allowedField, key, objectFields, safeText, unavailable, type AssetScope, type Queue } from "./asset-values.js";
import { matchesImage, type GraphImages } from "./graph-images.js";
import { validateImageFile } from "./image-files.js";
import { MAX_STORED_IMAGE_BYTES } from "./image-format.js";
import type { StoredImage, StoredNode } from "./internal-types.js";

type ImageOperations = Pick<AssetLibrary, "images" | "attach" | "readImage" | "removeImage">;

// In 0.6.3 only these known annotations can be separated from private, flat storage metadata.
const legacyFields = new Set(["addedBy", "jobId", "form", "provider", "model", "prompt", "shotId"]);

function imageMetadata(input: unknown, legacy = false): Record<string, string> {
  objectFields(input);
  const fields = Object.entries(input);

  if (!legacy && fields.length > 32) unavailable();

  const values: Record<string, string> = {};

  for (const [field, value] of fields) {
    if (legacy && !legacyFields.has(field)) continue;

    const allowed = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(field) && allowedField(field)
      && !/^(?:caption|role|size|hash|channel|checksum|storage|file)$/i.test(field);

    if (allowed && typeof value === "string" && value.length <= 16_384 && safeText(value)) {
      values[field] = value;
    } else if (!legacy) unavailable();
  }

  return values;
}

function annotations(row: StoredImage) {
  if (row.metadata.assetFields === undefined) return imageMetadata(row.metadata, true);

  return imageMetadata(row.metadata.assetFields);
}

function imageDto(row: StoredImage): AssetImage {
  validateImageFile(row);

  return {
    id: key(row.id),
    recordId: key(row.nodeId),
    mimeType: row.mimeType,
    role: key(row.role),
    caption: safeText(row.caption) ? row.caption : "",
    metadata: annotations(row),
    createdAt: new Date(row.createdAt),
  };
}

export function createAssetImages(
  { ownerId, namespace }: AssetScope,
  images: GraphImages,
  owned: (id: string) => Promise<StoredNode | undefined>,
  run: Queue,
): ImageOperations {
  async function image(id: string) {
    const row = await images.byId(key(id));

    if (!row || row.id !== id) return;

    const node = await owned(row.nodeId);

    if (node && matchesImage(row, node)) return row;
  }

  return {
    images: (recordId, role) => run(async () => {
      const node = await owned(recordId);

      if (!node) return [];

      const rows = await images.rows(recordId);

      return rows.filter((row) => matchesImage(row, node) && (role === undefined || row.role === role)).map(imageDto);
    }),

    async attach(recordId, input) {
      objectFields(input, ["bytes", "mimeType", "role", "caption", "metadata"]);
      const { mimeType, role, caption, bytes } = input;

      if (!isUint8Array(bytes) || !bytes.byteLength || bytes.byteLength > MAX_STORED_IMAGE_BYTES) unavailable();

      if (caption != null && (typeof caption !== "string" || !safeText(caption))) unavailable();

      const copy = Buffer.from(bytes);
      const metadata = imageMetadata(input.metadata ?? {});

      return run(async () => {
        if (!await owned(recordId)) unavailable();

        const row = await images.storeBytes(recordId, ownerId, { role, caption }, copy, mimeType, {
          assetFields: metadata,
          namespace,
        });

        return imageDto(row);
      });
    },

    readImage: (id) => run(async () => {
      const row = await image(id);

      if (row) return { image: imageDto(row), bytes: await images.bytes(row) };
    }),

    removeImage: (id) => run(async () => {
      if (!await image(id)) return false;

      await images.remove(id, ownerId);

      return true;
    }),
  };
}
