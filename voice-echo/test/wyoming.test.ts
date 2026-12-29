import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeEvent, WyomingReader } from "../src/wyoming.js";

test("events survive any split of the byte stream", () => {
  const bytes = Buffer.concat([
    encodeEvent("audio-chunk", { rate: 16000 }, Buffer.from([1, 10, 3])),
    encodeEvent("played"),
  ]);
  const reader = new WyomingReader();
  const events = [...bytes].flatMap((byte) => reader.feed(Buffer.from([byte])));

  assert.deepEqual(events.map(({ type }) => type), ["audio-chunk", "played"]);
  assert.deepEqual(events[0]!.data, { rate: 16000 });
  assert.deepEqual([...events[0]!.payload], [1, 10, 3]);
});

test("an absurd length is refused instead of buffered", () => {
  assert.throws(() => new WyomingReader().feed(Buffer.from('{"type":"x","payload_length":999999999}\n')), /invalid length/);
});
