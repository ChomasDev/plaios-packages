import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";
import type { ApprovalRequest } from "@plaios/core/domain";

export function fingerprint({ manifest, context, input, attachmentDigest }: ApprovalRequest): string {
  const identity = [context.userId, manifest.id, manifest.name ?? null, manifest.version ?? null];

  if (attachmentDigest !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(attachmentDigest)) throw new TypeError("Invalid attachment digest");

    identity.push(attachmentDigest);
  }

  return createHash("sha256").update(canonical([...identity, input])).digest("hex");
}

/** The version stays out: updating the plugin does not take back what the owner allowed. */
export function scopeFingerprint(userId: string, capabilityId: string, key: string): string {
  return createHash("sha256").update(canonical(["scope", userId, capabilityId, key])).digest("hex");
}

// JSON.stringify alone drops fields, evaluates toJSON and conflates some invalid values with null.
function canonical(value: unknown, depth = 0): string {
  if (depth > 64) throw new TypeError("Tool arguments are too deeply nested.");

  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return Object.is(value, -0) ? "-0" : String(value);
  }

  if (typeof value !== "object" || isProxy(value)) {
    throw new TypeError("Expected JSON tool arguments.");
  }

  const keys = Reflect.ownKeys(value);
  const child = (key: string) => {
    const field = Object.getOwnPropertyDescriptor(value, key);

    if (!field?.enumerable || !("value" in field)) {
      throw new TypeError("Expected plain JSON fields.");
    }

    return canonical(field.value, depth + 1);
  };

  if (Array.isArray(value)) {
    if (keys.length !== value.length + 1) {
      throw new TypeError("Expected a dense JSON array.");
    }

    return `[${Array.from({ length: value.length }, (_, i) => child(String(i))).join(",")}]`;
  }

  const prototype = Object.getPrototypeOf(value);

  if ((prototype !== Object.prototype && prototype !== null) || keys.some((key) => typeof key !== "string")) {
    throw new TypeError("Expected a plain JSON object.");
  }

  const fields = (keys as string[]).sort().map((key) => `${JSON.stringify(key)}:${child(key)}`);

  return `{${fields.join(",")}}`;
}
