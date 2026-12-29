// Same as @plaios/telegram src/transcriber.ts; keep the two in sync until it moves to a shared package.

export const DEFAULT_TRANSCRIPTION_MODEL = "gpt-4o-mini-transcribe";
export const DEFAULT_TRANSCRIPTION_LANGUAGE = "it";

const TRANSCRIPTIONS_URL = "https://api.openai.com/v1/audio/transcriptions";

export interface TranscriberOptions {
  apiKey: string;
  fetch: typeof globalThis.fetch;
  model?: string;
  /** ISO-639-1 code; "auto" or empty lets the model detect it. */
  language?: string;
  timeoutMs: number;
}

export interface TranscriptionAudio {
  bytes: Uint8Array<ArrayBuffer>;
  fileName: string;
  mediaType: string;
}

/** Speech to text through the OpenAI audio transcription endpoint. */
export class OpenAiTranscriber {
  private readonly model: string;
  private readonly language?: string;

  constructor(private readonly options: TranscriberOptions) {
    this.model = options.model?.trim() || DEFAULT_TRANSCRIPTION_MODEL;
    const language = (options.language ?? DEFAULT_TRANSCRIPTION_LANGUAGE).trim().toLowerCase();
    this.language = language && language !== "auto" ? language : undefined;
  }

  async transcribe(audio: TranscriptionAudio, lifetime?: AbortSignal): Promise<string> {
    lifetime?.throwIfAborted();
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const form = new FormData();
    form.append("file", new Blob([audio.bytes], { type: audio.mediaType }), audio.fileName);
    form.append("model", this.model);
    form.append("response_format", "json");
    if (this.language) form.append("language", this.language);

    let response: Response;
    try {
      response = await this.options.fetch(TRANSCRIPTIONS_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${this.options.apiKey}` },
        body: form,
        signal: lifetime ? AbortSignal.any([lifetime, timeout]) : timeout,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new Error(`transcription timed out after ${Math.round(this.options.timeoutMs / 1_000)} seconds`);
      }
      throw error;
    }

    if (!response.ok) {
      throw new Error(`OpenAI transcription failed (${response.status}): ${await errorDetail(response)}`);
    }
    const result = (await response.json()) as { text?: unknown };
    return typeof result.text === "string" ? result.text.trim() : "";
  }
}

async function errorDetail(response: Response): Promise<string> {
  const body = await response.text().catch(() => "");
  try {
    const message = (JSON.parse(body) as { error?: { message?: unknown } }).error?.message;
    if (typeof message === "string") return message.slice(0, 300);
  } catch {
    // Not JSON: fall through to the raw body.
  }
  return body.slice(0, 300) || response.statusText;
}
