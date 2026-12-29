import type { CallState, LiveCall } from "@plaios/microfrontend";
import { MORBIDA } from "@plaios/voice-profile/profile";
import { exchangeOffer } from "./connection.js";
import { LiveEvents } from "./live-events.js";
import type { AudioProfile, VoiceBridge } from "./session.js";
import { record, VoiceEvents, type VoiceLine, type VoiceOutput } from "./voice-events.js";

export interface CallOptions {
  profile?: AudioProfile;
  inputId?: string;
  outputId?: string;
  /** Titles of the apps the page can open while talking. */
  apps?: readonly string[];
  onWindow?: VoiceOutput["window"];
  /** Present when the page can start agents. */
  onAgent?: VoiceOutput["agent"];
  onChange(state: CallState): void;
}

const START_TIMEOUT_MS = 35_000;
const KEPT_LINES = 50;

export const canPickOutput = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

/** One conversation, from the microphone permission to the last word. It lives until `end`, whoever draws it. */
export class VoiceCall implements LiveCall {
  readonly levels = { user: 0, assistant: 0 };
  private readonly abort = new AbortController();
  private readonly pc = new RTCPeerConnection();
  private readonly player = new Audio();
  private readonly audio = new AudioContext();
  private state: CallState = { status: "connecting", lines: [] };
  private mic?: MediaStream;
  private events?: VoiceEvents | LiveEvents;
  private receiver?: HTMLAudioElement;
  private timeout?: ReturnType<typeof setTimeout>;
  private sessionKey?: string;
  private isGrowing = false;
  private isMuted = false;

  constructor(private readonly bridge: VoiceBridge, private readonly options: CallOptions) {
    options.onChange(this.state);
    void this.start().catch((error: unknown) => {
      this.fail(error instanceof Error ? error.message : "Non riesco ad aprire la chiamata.");
    });
  }

  mute(isMuted: boolean): void {
    this.isMuted = isMuted;
    this.mic?.getAudioTracks().forEach((track) => { track.enabled = !isMuted; });
    if (isMuted) this.levels.user = 0;
  }

  setSpeaker(outputId: string): Promise<void> {
    return this.player.setSinkId(outputId);
  }

  end(): void {
    if (this.isEnded) return;

    this.update({ status: "ended" });
    clearTimeout(this.timeout);
    const closing = this.events?.close();
    this.abort.abort();
    this.pc.close();
    this.mic?.getTracks().forEach((track) => track.stop());
    void this.audio.close();
    this.player.srcObject = null;
    if (this.receiver) this.receiver.srcObject = null;
    Object.assign(this.levels, { user: 0, assistant: 0 });

    const key = this.sessionKey;
    if (key) void Promise.resolve(closing).finally(() => this.bridge.endSession(key)).catch(() => {
      this.update({ error: "Non so se PLAIOS ha chiuso la chiamata." });
    });
  }

  private get isEnded(): boolean {
    return this.state.status === "ended";
  }

  private update(change: Partial<CallState>): void {
    this.state = { ...this.state, ...change };
    this.options.onChange(this.state);
  }

  private fail(error: string): void {
    if (this.isEnded) return;

    this.update({ error });
    this.end();
  }

  /** The words of a line that is still growing are replaced, not repeated. */
  private write(line: VoiceLine, isGrowing: boolean): void {
    const { lines } = this.state;
    const replaces = this.isGrowing && lines.at(-1)?.role === line.role;
    this.isGrowing = isGrowing;
    this.update({ lines: [...(replaces ? lines.slice(0, -1) : lines), line].slice(-KEPT_LINES) });
  }

  private async start(): Promise<void> {
    if (!navigator.mediaDevices) throw new Error("Il microfono funziona solo su HTTPS o su localhost.");

    const { audio, pc, player, bridge } = this;
    const { profile, inputId, outputId, apps, onAgent } = this.options;
    const isLive = bridge.model.startsWith("gpt-live");
    const isProcessed = bridge.profile === MORBIDA;

    if (isProcessed && (!audio.audioWorklet || typeof AudioWorkletNode === "undefined")) {
      throw new Error("Questo browser non può usare il profilo Morbida. Toglilo dalle impostazioni.");
    }

    await audio.resume();
    if (this.isEnded) return;

    const mic = await navigator.mediaDevices.getUserMedia({ audio: inputId ? { deviceId: inputId } : true });
    this.mic = mic;

    if (this.isEnded) {
      mic.getTracks().forEach((track) => track.stop());
      return;
    }

    const [track] = mic.getAudioTracks();
    if (!track) throw new Error("Il microfono scelto non manda audio.");

    this.mute(this.isMuted);
    pc.addTrack(track, mic);
    meter(audio, mic, (level) => { this.levels.user = this.isMuted ? 0 : level; });

    player.autoplay = true;
    if (canPickOutput && outputId) await player.setSinkId(outputId).catch(() => undefined);
    if (isProcessed) await audio.audioWorklet.addModule(new URL("./worklet.js", import.meta.url));
    if (this.isEnded) return;

    pc.ontrack = (event) => this.play(event, isProcessed);
    pc.onconnectionstatechange = () => {
      if (["failed", "disconnected", "closed"].includes(pc.connectionState)) this.fail("La connessione è caduta.");
    };

    const channel = pc.createDataChannel("oai-events");
    const output = this.output(channel);
    channel.onmessage = ({ data }) => void this.receive(data, isLive).catch(() => output.error("Non ho capito un messaggio della chiamata."));
    channel.onclose = () => this.fail("La chiamata si è chiusa.");
    this.timeout = setTimeout(() => this.fail("La chiamata non è partita in tempo."), START_TIMEOUT_MS);

    await exchangeOffer(pc, bridge, { profile, apps, agents: onAgent !== undefined }, this.abort.signal, (key) => {
      this.sessionKey = key;
      this.events = isLive ? new LiveEvents(bridge, key, output) : new VoiceEvents(bridge, key, output);
    });

    // GPT-Live says by itself when it starts to listen.
    if (!isLive) this.begin();
  }

  private begin(): void {
    clearTimeout(this.timeout);
    if (!this.isEnded) this.update({ status: "live" });
  }

  private async receive(data: string, isLive: boolean): Promise<void> {
    const event: unknown = JSON.parse(data);
    if (this.isEnded || !record(event)) return;

    if (isLive && event.type === "error") return this.fail("GPT-Live ha segnalato un errore.");
    if (isLive && event.type === "session.closed") return this.end();
    if (isLive && event.type === "session.started") this.begin();

    await this.events?.handle(event);
  }

  private output(channel: RTCDataChannel): VoiceOutput {
    return {
      push: (line) => this.write(line, false),
      hear: (line) => this.write(line, true),
      window: (request) => this.options.onWindow?.(request) ?? false,
      agent: (request) => this.options.onAgent?.(request) ?? false,
      send: (event) => {
        if (channel.readyState === "open") channel.send(JSON.stringify(event));
      },
      error: (error) => {
        if (!this.isEnded) this.update({ error });
      },
    };
  }

  private play({ track, streams }: RTCTrackEvent, isProcessed: boolean): void {
    if (track.kind !== "audio" || this.isEnded) return;

    try {
      const stream = streams[0] ?? new MediaStream([track]);
      const playback = isProcessed ? this.process(stream) : stream;
      this.player.srcObject = playback;
      void this.player.play().catch(() => this.fail("Non riesco a usare questo altoparlante."));
      meter(this.audio, playback, (level) => { this.levels.assistant = level; });
    } catch {
      this.fail("Non riesco a riprodurre la voce.");
    }
  }

  private process(stream: MediaStream): MediaStream {
    // Chromium needs a playing receiver to feed the remote track to Web Audio.
    const receiver = new Audio();
    receiver.muted = true;
    receiver.srcObject = stream;
    this.receiver = receiver;
    void receiver.play().catch(() => this.fail("Non riesco a ricevere la voce."));

    const effect = new AudioWorkletNode(this.audio, "plaios-voice", { outputChannelCount: [1] });
    effect.onprocessorerror = () => this.fail("Il profilo della voce si è interrotto.");
    const speaker = this.audio.createMediaStreamDestination();
    this.audio.createMediaStreamSource(stream).connect(effect).connect(speaker);

    return speaker.stream;
  }
}

const METER_MS = 60;

/** Feeds a smoothed 0..1 loudness into `onLevel`. A timer keeps going when the call is in a window of its own and the page is hidden. */
function meter(audio: AudioContext, stream: MediaStream, onLevel: (level: number) => void): void {
  const analyser = audio.createAnalyser();
  analyser.fftSize = 512;
  audio.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  let level = 0;

  const timer = setInterval(() => {
    if (audio.state === "closed") return clearInterval(timer);

    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += ((sample - 128) / 128) ** 2;

    level = level * 0.5 + Math.min(1, Math.sqrt(sum / samples.length) * 4) * 0.5;
    onLevel(level);
  }, METER_MS);
}
