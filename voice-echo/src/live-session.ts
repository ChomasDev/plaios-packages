import { createVoiceEffect } from "@plaios/voice-profile/effect";
import { LIVE_RATE, MORBIDA, outputVoice } from "@plaios/voice-profile/profile";
import { microphoneToLive } from "./audio.js";

const LIVE_URL = "wss://api.openai.com/v1/live/sessions";
const START_TIMEOUT_MS = 10_000;
const CLOSE_TIMEOUT_MS = 5_000;

export interface Transcript {
  text: string;
  startMs: number;
  endMs: number;
}

export interface LiveSessionOptions {
  apiKey: string;
  model: string;
  voice: string;
  instructions: string;
  profile?: string;
  announcement?: string;
  onStarted?(): void;
  onAudio(pcm: Buffer): void;
  onUserText(transcript: Transcript): void;
  onAssistantText(transcript: Transcript): void;
  onDelegation(id: string): void;
  /** Billed seconds since the session started. */
  onUsage(seconds: number): void;
  /** Called once, also when the session could not start. */
  onClosed(error?: string): void;
}

interface LiveEvent {
  type: string;
  delta?: string;
  start_ms?: number;
  end_ms?: number;
  delegation?: { id: string };
  usage?: { seconds?: number };
}

/** One GPT-Live call. Nothing outside this file knows OpenAI's protocol, so another full-duplex model can replace it. */
export class LiveSession {
  private readonly socket: WebSocket;
  private readonly resample = microphoneToLive();
  private readonly effect?: (sample: number) => number;
  private readonly startTimer: NodeJS.Timeout;
  private waiting: Buffer[] | undefined = [];
  private startedAt?: number;
  private lastError?: string;
  private isClosed = false;

  constructor(private readonly options: LiveSessionOptions) {
    if (options.profile === MORBIDA) this.effect = createVoiceEffect(LIVE_RATE);

    // Node's WebSocket accepts headers here; the browser types TypeScript knows do not.
    const headers = { headers: { authorization: `Bearer ${options.apiKey}` } } as unknown as string[];
    this.socket = new WebSocket(LIVE_URL, headers);
    this.startTimer = setTimeout(() => this.finish("GPT-Live did not start in time"), START_TIMEOUT_MS);

    this.socket.onopen = () => this.sendStart();
    this.socket.onmessage = ({ data }) => this.readEvent(String(data));
    this.socket.onerror = () => { this.lastError ??= "The connection to GPT-Live failed"; };
    this.socket.onclose = () => this.finish(this.lastError ?? "GPT-Live closed the connection");
  }

  appendAudio(pcm: Buffer): void {
    if (this.isClosed) return;

    if (this.waiting) {
      this.waiting.push(pcm);
      return;
    }

    this.send({ type: "session.input_audio.append", audio: this.resample(pcm).toString("base64") });
  }

  /** Something to say aloud, in the model's own words. */
  comment(content: string, delegationId: string | null): void {
    this.send({ type: "session.commentary.append", delegation_id: delegationId, content });
  }

  close(): void {
    if (this.isClosed) return;

    if (!this.startedAt) {
      this.finish();
      return;
    }

    this.send({ type: "session.close" });
    setTimeout(() => this.finish(), CLOSE_TIMEOUT_MS).unref();
  }

  private sendStart(): void {
    this.send({
      type: "session.start",
      session: {
        model: this.options.model,
        store: false,
        input: this.options.announcement ? [{
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: this.options.announcement }],
        }] : undefined,
        instructions: this.options.instructions,
        audio: {
          format: { type: "audio/pcm", rate: LIVE_RATE },
          output: { voice: outputVoice(this.options.voice) },
        },
        delegation: { type: "client" },
      },
    });
  }

  private readEvent(data: string): void {
    let event: LiveEvent;

    try {
      event = JSON.parse(data) as LiveEvent;
    } catch {
      this.finish("GPT-Live returned invalid data");
      return;
    }

    if (typeof event?.type === "string") this.receive(event);
  }

  private receive(event: LiveEvent): void {
    if (this.isClosed) return;

    switch (event.type) {
      case "session.started":
        return this.started();
      case "session.output_audio.delta":
        return this.play(Buffer.from(event.delta ?? "", "base64"));
      case "session.input_transcript.delta":
        return this.options.onUserText(toTranscript(event));
      case "session.output_transcript.delta":
        return this.options.onAssistantText(toTranscript(event));
      case "session.delegation.created": {
        const id = event.delegation?.id;

        if (typeof id === "string" && id.trim()) this.options.onDelegation(id);

        return;
      }
      case "session.usage.updated": {
        const seconds = event.usage?.seconds;

        if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0) this.options.onUsage(seconds);

        return;
      }
      case "session.closed":
        return this.finish(this.lastError);
      case "error":
        // Provider errors can contain credentials and parts of a private request.
        this.lastError = "GPT-Live reported an error";
    }
  }

  private play(pcm: Buffer): void {
    if (this.effect) {
      for (let i = 0; i + 1 < pcm.length; i += 2) {
        const sample = this.effect(pcm.readInt16LE(i) / 32768);
        pcm.writeInt16LE(Math.round(sample * 32767), i);
      }
    }

    this.options.onAudio(pcm);
  }

  private started(): void {
    clearTimeout(this.startTimer);
    this.startedAt = Date.now();
    const waiting = this.waiting ?? [];
    this.waiting = undefined;

    for (const pcm of waiting) this.appendAudio(pcm);

    this.options.onStarted?.();
  }

  private send(event: Record<string, unknown>): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(event));
  }

  private finish(error?: string): void {
    if (this.isClosed) return;

    this.isClosed = true;
    clearTimeout(this.startTimer);

    if (this.startedAt) this.options.onUsage((Date.now() - this.startedAt) / 1000);

    this.socket.close();
    this.options.onClosed(error);
  }
}

function toTranscript(event: LiveEvent): Transcript {
  return {
    text: event.delta ?? "",
    startMs: event.start_ms ?? 0,
    endMs: event.end_ms ?? 0,
  };
}
