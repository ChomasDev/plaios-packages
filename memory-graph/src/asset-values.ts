import { createHash } from "node:crypto";
import type { AssetLibraryProvider, AssetRecord } from "@plaios/core/domain";
import { belongsTo, isRecord, validIdentity } from "./graph-values.js";
import type { StoredNode } from "./internal-types.js";

export type Queue = <T>(operation: () => Promise<T>) => Promise<T>;
export type AssetScope = Parameters<AssetLibraryProvider["openAssets"]>[0];

const reserved = new Set(["user-memory", "protocol", "chat-history", "night-reflection", "host", "plaios-chat"]);
const internal = new Set([
  "id", "type", "label", "owner", "ownerid", "user", "userid", "sessionid", "guest", "anonymous",
  "namespace", "nodeid", "recordid", "metadata", "embedding", "entry", "accesscount", "weight", "kind",
  "createdat", "updatedat", "lastaccessedat", "weightupdatedat", "source", "bytes", "mimetype",
  "auth", "authority", "identity", "isguest", "isanonymous", "session", "origin", "scope", "sourcechannel",
  "sourcemessageid", "inputmessageid", "assetfields", "prototype", "constructor", "file", "filename", "sourceid", "targetid",
]);

export function assetNamespace(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{0,62}$/.test(value) && !reserved.has(value);
}

export function checkedScope(input: AssetScope): AssetScope {
  objectFields(input, ["ownerId", "namespace"]);
  const { ownerId, namespace } = input;

  if (!validIdentity(ownerId) || /\p{Cs}/u.test(ownerId) || !assetNamespace(namespace)) {
    throw new Error("Invalid asset scope");
  }

  return { ownerId, namespace };
}

export function protectedRecord(node: StoredNode): boolean {
  return !node.entry && assetNamespace(node.metadata?.namespace);
}

export function inCollection(node: StoredNode | undefined, scope: AssetScope): node is StoredNode {
  return Boolean(node && !node.entry && node.type !== "memory" && node.metadata?.namespace === scope.namespace
    && belongsTo(node, scope.ownerId));
}

export function normalizedLabel(label: string): string {
  return label.trim().normalize("NFKC").toLowerCase();
}

export function assetId(scope: AssetScope, type: string, label: string): string {
  const identity = JSON.stringify([scope.ownerId, scope.namespace, type, normalizedLabel(label)]);

  return "asset-" + createHash("sha256").update(identity).digest("hex");
}

export function unavailable(): never {
  throw new Error("Asset unavailable");
}

export function key(value: unknown): string {
  if (typeof value !== "string" || !/^[\p{L}\p{N}_.:@-]{1,512}$/u.test(value) || /^\.+$/.test(value)) unavailable();

  return value;
}

export function safeText(value: string) {
  return typeof value === "string" && !value.includes("\0") && !/[\p{Cf}\p{Cs}]/u.test(value)
    && !value.includes("://") && !/\b(?:data|blob|file|upload|attachment):/i.test(value)
    && !/(?:^|[\s"'(=])(?:[a-z]:|~|\.{1,2})?[\\/]\S|[\\/]([^\s\\/]+[\\/]|\S+\.\w+)/i.test(value);
}

export function labelText(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || !safeText(value)) unavailable();

  return value.trim();
}

export function objectFields(value: unknown, allowed?: string[]): asserts value is Record<string, unknown> {
  if (!isRecord(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) unavailable();

  if (allowed && Object.keys(value).some((field) => !allowed.includes(field))) unavailable();
}

export function allowedField(field: string): boolean {
  const name = field.normalize("NFKC").toLowerCase().replace(/[-_.\s]/g, "");

  return Boolean(name) && safeText(field) && !field.startsWith("_") && !internal.has(name)
    && !/^(?:graph|owner|user|admin|authentic|authoriz|permission|session)|(?:path|imagefile|localfile|url|uri|sha256|base64)$/.test(name)
    && !/(?:token|password|secret|credential|apikey)$/.test(name);
}

// Keep only plain JSON. Drop private legacy fields on projection, reject them on new writes.
function clean(value: unknown, legacy: boolean, depth = 0): unknown {
  if (depth > 16) unavailable();

  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return value;

  if (typeof value === "string" && safeText(value)) return value;

  if (Array.isArray(value)) {
    return value.map((item) => clean(item, legacy, depth + 1)).filter((item) => item !== undefined);
  }

  if (isRecord(value)) {
    objectFields(value);
    const result: Record<string, unknown> = {};

    for (const [field, raw] of Object.entries(value)) {
      if (!allowedField(field)) {
        if (legacy) continue;

        unavailable();
      }

      const item = clean(raw, legacy, depth + 1);

      if (item !== undefined) result[field] = item;
    }

    return result;
  }

  if (!legacy) unavailable();
}

export function recordData(input: unknown, legacy = false): Record<string, unknown> {
  objectFields(input);

  return clean(input, legacy) as Record<string, unknown>;
}

export function recordDto(row: Pick<StoredNode, "id" | "type" | "label" | "data">): AssetRecord {
  return { id: key(row.id), type: key(row.type), label: labelText(row.label), data: recordData(row.data, true) };
}
