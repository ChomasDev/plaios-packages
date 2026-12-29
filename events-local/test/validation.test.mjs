import assert from "node:assert/strict";
import test from "node:test";
import { EventBusError, LocalEventBus } from "@plaios/events-local";

test("malformed names, wildcard publications, forged metadata and ambiguous IDs are rejected", async (t) => {
  const bus = new LocalEventBus();
  t.after(() => bus.close());
  const view = bus.scope("context:work");
  let calls = 0;
  view.subscribe("*", () => { calls++; });

  for (const name of [null, 1, "", " job", "job ", "a..b", "abc:*", "a/b", "abc\n", "a".repeat(129)]) {
    assert.throws(() => bus.scope(name), { code: "EVENT_INVALID_NAME" });
    assert.throws(() => view.subscribe(name, () => {}), { code: "EVENT_INVALID_NAME" });
    await assert.rejects(view.publish({ type: name }), { code: "EVENT_INVALID_NAME" });
  }

  assert.throws(() => bus.scope("*"), { code: "EVENT_INVALID_NAME" });
  assert.throws(() => view.subscribe("ready", null), { code: "EVENT_INVALID_HANDLER" });
  await assert.rejects(view.publish({ type: "*" }), { code: "EVENT_INVALID_NAME" });

  for (const value of ["", null, 2, "alice ", "\t", "a\u0000b", "ab\u200ccd", "a".repeat(257)]) {
    assert.throws(() => new LocalEventBus({ ownerId: value }), { code: "EVENT_INVALID_ID" });
    await assert.rejects(view.publish({ type: "ready", userId: value }), { code: "EVENT_INVALID_ID" });
    await assert.rejects(view.publish({ type: "ready", correlationId: value }), { code: "EVENT_INVALID_ID" });
  }

  for (const key of ["source", "at", "id", "message", Symbol()]) {
    await assert.rejects(view.publish({ type: "ready", [key]: "host" }), { code: "EVENT_INVALID_INPUT" });
  }

  for (const input of [null, [], 42, Object.create({ type: "ready" })]) {
    await assert.rejects(view.publish(input), { code: "EVENT_INVALID_INPUT" });
  }

  assert.equal(calls, 0);
  assert.equal(bus.microfrontendData().published, 0);
});

test("only plain JSON data passes, without invoking accessors, proxies or serialization hooks", async (t) => {
  const bus = new LocalEventBus();
  t.after(() => bus.close());
  let touched = false;

  function unsafe() {
    touched = true;
    throw new Error("sensitive content");
  }

  const accessor = Object.defineProperty({}, "type", { get: unsafe, enumerable: true });
  const proxy = new Proxy({}, { ownKeys: unsafe, getPrototypeOf: unsafe });
  await assert.rejects(bus.publish(accessor), { code: "EVENT_INVALID_INPUT" });
  await assert.rejects(bus.publish(proxy), EventBusError);

  const invalid = [
    null,
    [],
    "string",
    new Date(),
    Object.setPrototypeOf(Object(false), null),
    { boxed: Object.setPrototypeOf(Object(123n), null) },
    { missing: undefined },
    { special: NaN },
    { special: Infinity },
    { bigint: 1n },
    { nested: [new Map()] },
    { sparse: Array(4) },
    { extra: Object.assign([1], { another: 2 }) },
    { [Symbol()]: 42 },
    { nested: JSON.parse('{"__proto__":{"bad":true}}') },
    { constructor: { prototype: {} } },
    { nested: accessor },
    { nested: proxy },
    { toJSON: unsafe },
    Object.defineProperty({}, "hidden", { value: "private" }),
  ];

  for (const data of invalid) {
    await assert.rejects(bus.publish({ type: "ready", data }), { code: "EVENT_INVALID_DATA" });
  }

  assert.equal(touched, false);
  assert.equal(bus.microfrontendData().published, 0);
});

test("UTF-8 byte limit includes JSON escaping, and deep or wide graphs are bounded before encoding", async (t) => {
  const bus = new LocalEventBus();
  t.after(() => bus.close());
  const exact = { x: "a".repeat(16 * 1024 - 8) };
  await bus.publish({ type: "ready", data: exact });

  const cycle = {};
  cycle.self = cycle;
  let deep = {};
  for (let i = 0; i < 12; i++) deep = { child: deep };

  const invalid = [
    { x: exact.x + "a" },
    { x: "🌊".repeat(4096) },
    { x: "\n".repeat(8192) },
    { [exact.x + "abc"]: true },
    { list: Array(1024).fill(false) },
    cycle,
    deep,
  ];

  for (const data of invalid) {
    await assert.rejects(bus.publish({ type: "ready", data }), { code: "EVENT_DATA_LIMIT" });
  }

  assert.equal(bus.microfrontendData().published, 1);
});
