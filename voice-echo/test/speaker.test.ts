import assert from "node:assert/strict";
import { test } from "node:test";
import { createProfile, scoreSpeaker, type Embed } from "../src/speaker.js";

// Stands in for the model: "voices" are recordings of different loudness.
const embed: Embed = (samples) => {
  const loudness = samples.reduce((most, value) => Math.max(most, value), 0);

  return loudness > 0.3 ? new Float32Array([1, 0]) : new Float32Array([0, 1]);
};

test("the owner matches, another voice does not", () => {
  const profile = createProfile(embed, voice(0.5, 12))!;

  assert.ok(scoreSpeaker(embed, profile, voice(0.5, 4))! > 0.99);
  assert.ok(scoreSpeaker(embed, profile, voice(0.1, 4))! < 0.01);
});

test("a stranger speaking after the owner is not approved", () => {
  const profile = createProfile(embed, voice(0.5, 12))!;

  assert.ok(scoreSpeaker(embed, profile, Buffer.concat([voice(0.5, 6), voice(0.1, 3)]))! < 0.01);
});

test("too little speech gives no score and no profile, however long the silence", () => {
  const profile = createProfile(embed, voice(0.5, 12))!;

  assert.equal(scoreSpeaker(embed, profile, Buffer.concat([voice(0.5, 1), voice(0, 20)])), undefined);
  assert.equal(createProfile(embed, Buffer.concat([voice(0.5, 5), voice(0, 20)])), undefined);
});

function voice(volume: number, seconds: number): Buffer {
  const pcm = Buffer.alloc(seconds * 32_000);

  for (let index = 0; index < pcm.length / 2; index += 1) {
    pcm.writeInt16LE(Math.round(Math.sin(index / 5) * volume * 32_767), index * 2);
  }

  return pcm;
}
