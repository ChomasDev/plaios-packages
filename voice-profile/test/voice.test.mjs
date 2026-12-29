import assert from "node:assert/strict";
import test from "node:test";

import { createVoiceEffect } from "@plaios/voice-profile/effect";
import { LIVE_RATE, outputVoice } from "@plaios/voice-profile/profile";

test("preserves preset names and encodes custom voice ids", () => {
  assert.equal(outputVoice("marin"), "marin");
  assert.deepEqual(outputVoice("voice_example"), { id: "voice_example" });
});

test("connections have independent gain, filter and pitch history", () => {
  const loud = createVoiceEffect(LIVE_RATE);
  const silence = createVoiceEffect(LIVE_RATE);
  let peak = 0;

  for (let i = 0; i < LIVE_RATE * 2; i++) {
    const sample = loud(Math.sin(2 * Math.PI * i * 220 / LIVE_RATE));
    assert.ok(Number.isFinite(sample));
    assert.equal(silence(0), 0);
    peak = Math.max(peak, Math.abs(sample));
  }

  assert.ok(peak > 0.02 && peak <= 1);
  assert.equal(createVoiceEffect(LIVE_RATE)(0), 0);
});

test("packet boundaries do not change samples when the stream reuses its filter", () => {
  const samples = Float32Array.from({ length: 10_000 }, (_, i) => 0.2 * Math.sin(i / 11));
  const expected = samples.map(createVoiceEffect(LIVE_RATE));
  const process = createVoiceEffect(LIVE_RATE);
  const actual = new Float32Array(samples.length);

  for (let start = 0; start < samples.length; start += 173) {
    actual.set(samples.subarray(start, start + 173).map(process), start);
  }

  assert.deepEqual(actual, expected);
});
