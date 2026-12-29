import { createAssetImages } from "./asset-images.js";
import type { AssetLibrary } from "@plaios/core/domain";
import {
  assetId,
  inCollection,
  key,
  labelText,
  normalizedLabel,
  objectFields,
  recordData,
  recordDto,
  unavailable,
  type AssetScope,
  type Queue,
} from "./asset-values.js";
import type { GraphStore } from "./graph-store.js";
import { belongsTo } from "./graph-values.js";
import type { GraphWriter } from "./graph-writer.js";
import type { StoredNode } from "./internal-types.js";

/** Only the frozen operations leave the provider. Neither the scope nor the store is exposed. */
export function createAssetLibrary(
  scope: AssetScope,
  store: GraphStore,
  writer: GraphWriter,
  queue: Queue,
): AssetLibrary {
  const { ownerId, namespace } = scope;
  const run: Queue = (operation) => queue(operation).catch(unavailable);

  async function owned(id: string) {
    const node = await store.node(key(id));

    if (inCollection(node, scope) && node.id === id) return node;
  }

  async function records(type: string) {
    const nodes = await store.nodes({ userId: ownerId, type: key(type) });

    return nodes.filter((node) => node.type === type && inCollection(node, scope));
  }

  async function find(type: string, label: string, id?: string): Promise<StoredNode | undefined> {
    const match = (node: StoredNode) => node.type === type && normalizedLabel(node.label) === normalizedLabel(label);

    if (id !== undefined) {
      const current = await owned(id);

      if (!current || !match(current)) unavailable();

      return current;
    }

    // Existing 0.6.3 records keep their original, possibly non-deterministic IDs.
    const matches = (await records(type)).filter(match);

    if (matches.length > 1) unavailable();

    return matches[0];
  }

  const library: AssetLibrary = {
    list: (type) => run(async () => (await records(type)).map(recordDto)),

    async save(input) {
      objectFields(input, ["id", "type", "label", "data"]);
      const type = key(input.type);
      const label = labelText(input.label);
      const data = recordData(input.data);
      const id = input.id === undefined ? undefined : key(input.id);

      if (type === "memory") unavailable();

      return run(async () => {
        const previous = await find(type, label, id);
        const recordId = previous?.id ?? assetId(scope, type, label);

        if (!previous && await store.node(recordId)) unavailable();

        const result = await writer.upsertNode({
          id: recordId,
          type,
          label,
          data,
          userId: ownerId,
          metadata: { namespace },
          kind: "semantic",
        });

        return recordDto(result);
      });
    },

    remove: (id) => run(async () => {
      if (!await owned(id)) return false;

      return await store.removeNodes([id]) === 1;
    }),

    link: (sourceId, targetId, relation) => run(async () => {
      if (sourceId === targetId || !await owned(sourceId) || !await owned(targetId)) unavailable();

      await writer.link({ sourceId, targetId, type: key(relation), metadata: { namespace } });
    }),

    async linkNamed(sourceId, label, types, relation) {
      if (!Array.isArray(types) || !types.length) unavailable();

      const allowed = new Set(types.map(key));
      const name = normalizedLabel(labelText(label));

      return run(async () => {
        if (!await owned(sourceId)) return false;

        let target: StoredNode | undefined;

        for (const type of allowed) {
          for (const node of await store.nodes({ userId: ownerId, type })) {
            if (node.entry || node.type !== type || !belongsTo(node, ownerId)) continue;

            if (node.metadata.namespace !== undefined && node.metadata.namespace !== "user-memory") continue;

            if (normalizedLabel(node.label) !== name) continue;

            if (target) return false;

            target = node;
          }
        }

        if (!target) return false;

        await writer.link({
          sourceId,
          targetId: target.id,
          type: key(relation),
          metadata: { namespace },
        });

        return true;
      });
    },

    ...createAssetImages(scope, store.images, owned, run),
  };

  return Object.freeze(library);
}
