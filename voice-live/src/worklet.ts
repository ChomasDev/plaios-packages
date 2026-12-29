import { createVoiceEffect } from "@plaios/voice-profile/effect";

declare const sampleRate: number;
declare class AudioWorkletProcessor {}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class VoiceProcessor extends AudioWorkletProcessor {
  private readonly effect = createVoiceEffect(sampleRate);

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0];
    const output = outputs[0]![0]!;

    for (let i = 0; i < output.length; i++) output[i] = this.effect(input?.[i] ?? 0);

    return true;
  }
}

registerProcessor("plaios-voice", VoiceProcessor);
