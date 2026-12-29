/** Everything here is 16 kHz mono signed 16-bit, the Echo's microphone format. */
export const RATE = 16_000;
export const BYTES_PER_MS = RATE * 2 / 1000;
const FRAME_SAMPLES = RATE / 50;
/** Frames this far under the loudest one are pauses, not speech. */
const PAUSE_RATIO = 0.05;
const MIN_SPEECH_LEVEL = 0.003;

/** Loudness from 0 to 1. */
export function level(pcm: Buffer): number {
  return samplesLevel(toSamples(pcm));
}

export function toSamples(pcm: Buffer): Float32Array {
  const samples = new Float32Array(Math.floor(pcm.length / 2));

  for (let index = 0; index < samples.length; index += 1) samples[index] = pcm.readInt16LE(index * 2) / 32768;

  return samples;
}

/** The recording without its pauses, so silence neither counts as speech nor blurs the voice print. */
export function withoutPauses(pcm: Buffer): Float32Array {
  const samples = toSamples(pcm);
  const frames: Float32Array[] = [];

  for (let start = 0; start + FRAME_SAMPLES <= samples.length; start += FRAME_SAMPLES) {
    frames.push(samples.subarray(start, start + FRAME_SAMPLES));
  }

  const levels = frames.map(samplesLevel);
  const loudest = levels.reduce((most, value) => Math.max(most, value), 0);
  const minimum = Math.max(MIN_SPEECH_LEVEL, loudest * PAUSE_RATIO);
  const spoken = frames.filter((_, index) => levels[index]! >= minimum);
  const result = new Float32Array(spoken.length * FRAME_SAMPLES);
  spoken.forEach((frame, index) => result.set(frame, index * FRAME_SAMPLES));

  return result;
}

function samplesLevel(samples: Float32Array): number {
  if (!samples.length) return 0;

  return Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
}

/** The most recent audio, addressed by its position in the session. */
export class AudioHistory {
  private chunks: Buffer[] = [];
  private firstByte = 0;
  private endByte = 0;

  constructor(private readonly keepMs: number) {}

  append(pcm: Buffer): void {
    this.chunks.push(pcm);
    this.endByte += pcm.length;

    while (this.endByte - this.firstByte > this.keepMs * BYTES_PER_MS) this.firstByte += this.chunks.shift()!.length;
  }

  slice(startMs: number, endMs: number): Buffer {
    const start = Math.max(0, Math.round(startMs) * BYTES_PER_MS - this.firstByte);
    const end = Math.max(start, Math.round(endMs) * BYTES_PER_MS - this.firstByte);

    return Buffer.concat(this.chunks).subarray(start, end);
  }
}

/** One sample of latency preserves continuity across arbitrary 16 kHz microphone packets. */
export function microphoneToLive(): (pcm: Buffer) => Buffer {
  let phase = 0;
  let previous = 0;

  return (pcm) => {
    const samples = Math.floor(pcm.length / 2);
    const output = Buffer.allocUnsafe(Math.ceil((samples * 3 - phase) / 2) * 2);
    let offset = 0;

    for (let i = 0; i < samples; i++) {
      const current = pcm.readInt16LE(i * 2);

      while (phase < 3) {
        const sample = previous + (current - previous) * phase / 3;
        output.writeInt16LE(Math.round(sample), offset);
        offset += 2;
        phase += 2;
      }

      previous = current;
      phase -= 3;
    }

    return output;
  };
}
