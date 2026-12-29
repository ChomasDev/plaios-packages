import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { RATE, withoutPauses } from "./audio.js";

const MODEL_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_CAM++_LM.onnx";
const MODEL_SHA256 = "0be5daa2973ccf935ff75016ac908e78a2b8bba6b0d92a4d51474a6f4e767704";
const WINDOW_SAMPLES = RATE * 3;
/** Under this much speech, voice prints of different people overlap: measured, not guessed. */
const MIN_SAMPLES = RATE * 1.5;
export const ENROLMENT_SECONDS = 20;
const MIN_ENROLMENT_SAMPLES = RATE * 10;

export type Embed = (samples: Float32Array) => Float32Array;

/** Downloads the voice model once, then runs it on this machine: recordings never leave it. */
export async function loadEmbedder(modelPath: string): Promise<Embed> {
  if (!existsSync(modelPath)) await downloadModel(modelPath);

  const { default: sherpa } = await import("sherpa-onnx-node");
  const extractor = new sherpa.SpeakerEmbeddingExtractor({
    model: modelPath,
    numThreads: 2,
    debug: false,
  });

  return (samples) => {
    const stream = extractor.createStream();
    stream.acceptWaveform({ samples, sampleRate: RATE });
    stream.inputFinished();

    return extractor.compute(stream, false);
  };
}

async function downloadModel(modelPath: string): Promise<void> {
  const response = await fetch(MODEL_URL);

  if (!response.ok) {
    throw new Error(`The voice recognition model could not be downloaded (${response.status})`);
  }

  const model = Buffer.from(await response.arrayBuffer());

  if (createHash("sha256").update(model).digest("hex") !== MODEL_SHA256) {
    throw new Error("The downloaded voice recognition model is not the expected file");
  }

  await mkdir(dirname(modelPath), { recursive: true });
  await writeFile(`${modelPath}.part`, model);
  await rename(`${modelPath}.part`, modelPath);
}

/** Seconds of actual speech in a recording. */
export function speechSeconds(pcm: Buffer): number {
  return withoutPauses(pcm).length / RATE;
}

/** The owner's voice print, or undefined when the recording holds too little speech. */
export function createProfile(embed: Embed, pcm: Buffer): number[] | undefined {
  const speech = withoutPauses(pcm);

  if (speech.length < MIN_ENROLMENT_SAMPLES) return undefined;

  const prints = windowsOf(speech).map((window) => normalize(embed(window)));
  const sum = prints[0]!.map((_, index) => prints.reduce((total, print) => total + print[index]!, 0));

  return [...normalize(sum)];
}

/**
 * How much a recording sounds like the profile, from -1 to 1; undefined when it is too short to tell.
 * The worst window counts, so another person speaking in part of it lowers the score.
 */
export function scoreSpeaker(embed: Embed, profile: readonly number[], pcm: Buffer): number | undefined {
  const speech = withoutPauses(pcm);

  if (speech.length < MIN_SAMPLES) return undefined;

  return Math.min(...windowsOf(speech).map((window) => dot(normalize(embed(window)), profile)));
}

/** Three-second windows; the last one ends with the recording, so its final words are always covered. */
function windowsOf(speech: Float32Array): Float32Array[] {
  const windows: Float32Array[] = [];

  for (let start = 0; start + WINDOW_SAMPLES < speech.length; start += WINDOW_SAMPLES) {
    windows.push(speech.slice(start, start + WINDOW_SAMPLES));
  }

  windows.push(speech.slice(-WINDOW_SAMPLES));

  return windows;
}

function normalize(vector: Float32Array): Float32Array {
  const length = Math.sqrt(dot(vector, vector));

  return vector.map((value) => value / length);
}

function dot(left: Float32Array, right: ArrayLike<number>): number {
  return left.reduce((sum, value, index) => sum + value * right[index]!, 0);
}
