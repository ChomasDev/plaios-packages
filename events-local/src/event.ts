import { randomUUID } from "node:crypto";
import { types } from "node:util";
import type { DomainEvent, EventInput } from "@plaios/core";

const MAX_BYTES = 16 * 1024;
const MAX_DEPTH = 12;
const MAX_VALUES = 1_024;
const MAX_NAME_LENGTH = 128;
const MAX_ID_LENGTH = 256;
const INPUT_FIELDS = new Set(["type", "userId", "correlationId", "data"]);
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:[.:][a-zA-Z0-9][a-zA-Z0-9_-]*)*$/;

const messages = {
  EVENT_CLOSED: "The local event bus is closed.",
  EVENT_INVALID_NAME: "Invalid event type or component source.",
  EVENT_INVALID_ID: "Invalid user or correlation ID.",
  EVENT_INVALID_HANDLER: "An event handler must be a function.",
  EVENT_INVALID_INPUT: "Expected an event with only type, userId, correlationId and data.",
  EVENT_INVALID_DATA: "Event data must be a plain JSON object.",
  EVENT_DATA_LIMIT: "Event data exceeds the size or nesting limit.",
  EVENT_CHAIN_LIMIT: "This event chain reached its publication limit.",
};

export class EventBusError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
    this.name = "EventBusError";
  }
}

export function checkName(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length > MAX_NAME_LENGTH || !NAME.test(value)) {
    throw new EventBusError("EVENT_INVALID_NAME");
  }
}

export function checkId(value: unknown): asserts value is string | undefined {
  if (value === undefined) return;

  if (typeof value !== "string" || !value || value.length > MAX_ID_LENGTH ||
      value !== value.trim() || /\p{Cc}|\p{Cf}/u.test(value)) {
    throw new EventBusError("EVENT_INVALID_ID");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || types.isProxy(value)) return false;

  // JSON.stringify unwraps boxed primitives even after their prototype is removed.
  if (types.isBoxedPrimitive(value)) return false;

  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

function readField(
  object: object,
  key: string,
  code: "EVENT_INVALID_INPUT" | "EVENT_INVALID_DATA",
): unknown {
  const property = Object.getOwnPropertyDescriptor(object, key);

  if (!property?.enumerable || !Object.hasOwn(property, "value")) {
    throw new EventBusError(code);
  }

  return property.value;
}

function serialize(data: unknown): string {
  if (data === undefined) return "{}";

  if (!isRecord(data)) {
    throw new EventBusError("EVENT_INVALID_DATA");
  }

  // Bound work before encoding, including repeated references and cycles.
  let remaining = MAX_VALUES;
  let characters = MAX_BYTES;

  function visit(value: unknown, depth: number) {
    if (typeof value === "string") characters -= value.length;

    if (--remaining < 0 || depth > MAX_DEPTH || characters < 0) {
      throw new EventBusError("EVENT_DATA_LIMIT");
    }

    if (value === null || typeof value === "string" || typeof value === "boolean" ||
        Number.isFinite(value)) return;

    if (typeof value !== "object" || types.isProxy(value)) {
      throw new EventBusError("EVENT_INVALID_DATA");
    }

    const array = Array.isArray(value);

    if (array ? Object.getPrototypeOf(value) !== Array.prototype : !isRecord(value)) {
      throw new EventBusError("EVENT_INVALID_DATA");
    }

    const keys = Reflect.ownKeys(value);

    if (array && keys.length !== value.length + 1) {
      throw new EventBusError("EVENT_INVALID_DATA");
    }

    for (const [index, key] of keys.entries()) {
      if (array && key === "length") continue;

      if (typeof key !== "string" || UNSAFE_KEYS.has(key) || (array && key !== String(index))) {
        throw new EventBusError("EVENT_INVALID_DATA");
      }

      characters -= key.length;
      visit(readField(value, key, "EVENT_INVALID_DATA"), depth + 1);
    }
  }

  visit(data, 1);
  const json = JSON.stringify(data);

  if (Buffer.byteLength(json) > MAX_BYTES) {
    throw new EventBusError("EVENT_DATA_LIMIT");
  }

  return json;
}

export function prepareEvent(input: EventInput, source: string) {
  if (!isRecord(input)) {
    throw new EventBusError("EVENT_INVALID_INPUT");
  }

  const fields: Record<string, unknown> = Object.create(null);

  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string" || !INPUT_FIELDS.has(key)) {
      throw new EventBusError("EVENT_INVALID_INPUT");
    }

    fields[key] = readField(input, key, "EVENT_INVALID_INPUT");
  }

  const { type, userId, correlationId, data } = fields;
  checkName(type);
  checkId(userId);
  checkId(correlationId);

  const payload = serialize(data);
  const header: Omit<DomainEvent, "data"> = {
    id: randomUUID(),
    at: new Date().toISOString(),
    source,
    type,
    userId,
    correlationId,
  };

  return {
    header,
    copy: (): DomainEvent => ({ ...header, data: JSON.parse(payload) }),
  };
}
