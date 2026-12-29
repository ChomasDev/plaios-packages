import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createVoiceEffect } from "@plaios/voice-profile/effect";

interface Processor {
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

test("the packaged audio worklet is standalone and keeps independent effect history per call", async (t) => {
  const script = await readFile(new URL("../src/worklet.js", import.meta.url), "utf8");
  assert.doesNotMatch(script, /^\s*import\s/m);

  let Processor!: new () => Processor;
  const rate = 48_000;
  Object.assign(globalThis, {
    sampleRate: rate,
    AudioWorkletProcessor: class {},
    registerProcessor(name: string, processor: typeof Processor) {
      assert.equal(name, "plaios-voice");
      Processor = processor;
    },
  });
  t.after(() => {
    for (const key of ["sampleRate", "AudioWorkletProcessor", "registerProcessor"]) {
      Reflect.deleteProperty(globalThis, key);
    }
  });

  await import("../src/worklet.js");
  const voice = new Processor();
  const silent = new Processor();
  const effect = createVoiceEffect(rate);
  let peak = 0;

  for (let packet = 0; packet < 80; packet++) {
    const input = Float32Array.from({ length: 128 }, (_, i) => 0.1 * Math.sin((packet * 128 + i) / 20));
    const output = new Float32Array(input.length);
    assert.ok(voice.process([[input]], [[output]]));
    assert.deepEqual(output, input.map(effect));
    peak = Math.max(peak, ...output);

    assert.ok(silent.process([], [[output]]));
    assert.ok(output.every((value) => value === 0));
  }

  assert.ok(peak > 0.01 && peak < 1);
});
