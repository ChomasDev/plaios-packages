declare module "sherpa-onnx-node" {
  interface SpeakerStream {
    acceptWaveform(audio: { samples: Float32Array; sampleRate: number }): void;
    inputFinished(): void;
  }

  class SpeakerEmbeddingExtractor {
    constructor(options: { model: string; numThreads: number; debug: boolean });
    createStream(): SpeakerStream;
    compute(stream: SpeakerStream, enableExternalBuffer: boolean): Float32Array;
  }

  const sherpa: { SpeakerEmbeddingExtractor: typeof SpeakerEmbeddingExtractor };
  export default sherpa;
}
