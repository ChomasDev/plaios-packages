import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  CapabilityCatalog,
  Environment,
  InputInterface,
  InputListener,
  Memory,
  OutputContent,
  OutputInterface,
  System2,
} from "@plaios/core/domain";
import {
  DELEGATION,
  ITALIAN_VOICE,
  LIVE_MODEL,
  LIVE_RATE,
  MORBIDA,
  RESPONSE_STYLE,
} from "@plaios/voice-profile/profile";
import { renderAnnouncement } from "./announcement.js";
import { AUDIO_FORMAT, Conversation, PLAYBACK_FORMAT, QUIET_END, type SpokenRequest, type Utterance } from "./conversation.js";
import { isDisplay, runDelegate } from "./delegate.js";
import { EchoLink } from "./echo-link.js";
import { LiveSession } from "./live-session.js";
import { createProfile, ENROLMENT_SECONDS, loadEmbedder, scoreSpeaker, speechSeconds, type Embed } from "./speaker.js";
import { Store } from "./store.js";
import type { WyomingEvent } from "./wyoming.js";

const DATA_DIRECTORY = ".agent-os/voice-echo";
/** Not home-assistant.jev: it takes free text, so nothing can check which device a guest would touch. */
const GUEST_CAPABILITIES = "home-assistant.control";
const GUEST_BLOCKED_DOMAINS = "lock,cover,camera";
const SPEECH_URL = "https://api.openai.com/v1/audio/speech";
const ENROLMENT_WAIT_MS = 2 * 60_000;
const ENROLMENT_RECORDING_MS = 60_000;
/** Pressing the Echo's button to stop a reply also starts a new run, as soon as the reply has ended. */
const STALE_RUN_MS = 300;

const PERSONALITY = [
  "You are PLAIOS, a voice assistant at home, speaking through a small speaker in the room.",
  RESPONSE_STYLE,
  DELEGATION,
  "Delegate requests to show content on a screen. Approval happens only in Main. A spoken yes never grants it.",
  "Several people may talk to you. Whether a person may do something is decided by the backend, never by you: always delegate, and never claim to know who is speaking.",
  "A backend answer is only for the person who asked. If anyone asks to hear it again, continue it, or know more about it, delegate again, even if you still remember it, and say nothing of its content before the backend answers.",
  "Say something was done only after the backend confirmed it. If you did not understand, ask a short question.",
].join("\n");

export interface VoiceEchoOptions {
  host?: string;
  port?: number | string;
  apiKey?: string;
  system2: Pick<System2, "processWithFunctions">;
  liveModel?: string;
  voice?: string;
  profile?: string;
  env?: Pick<Environment, "get">;
  language?: string;
  instructions?: string;
  /** Injected by the host. A voice match by itself never supplies an identity. */
  ownerId?: string;
  device?: string;
  room?: string;
  idleSeconds?: number | string;
  dailyMinutes?: number | string;
  bargeInLevel?: number | string;
  speakerThreshold?: number | string;
  ownerCapabilities?: string;
  guestCapabilities?: string;
  guestBlockedDomains?: string;
  capabilityDiscovery: CapabilityCatalog;
  memory?: Pick<Memory, "remember">;
  cwd?: string;
}

interface Enrolment {
  expiresAt: number;
  chunks?: Buffer[];
}

export interface VoiceEchoStatus {
  connection: "connected" | "connecting";
  host: string;
  isTalking: boolean;
  minutesToday: number;
  dailyMinutes: number;
  lastError?: string;
  /** Whether the voice model is ready; without it everyone is a guest. */
  recognition: "ready" | "loading" | "failed";
  enrolledAt?: string;
  enrolment: "off" | "waiting" | "recording";
  enrolmentSeconds: number;
  threshold: number;
  ownerConfigured: boolean;
  device?: string;
  room?: string;
  lastVoice?: { at: string; score?: number; isOwner: boolean };
  ownerCapabilities: string[];
  guestCapabilities: string[];
  guestBlockedDomains: string[];
  capabilities: { id: string; description: string; ownerOnly: boolean }[];
}

/** An Amazon Echo running echo-dot-assist as PLAIOS's ears and mouth, with a full-duplex voice model in between. */
export class VoiceEcho implements InputInterface, OutputInterface {
  readonly channel = "voice-echo" as const;
  readonly description = "Speaks aloud on the Echo at home. Everyone in the room hears it.";
  readonly instructions = "Plain spoken sentences: no markdown, lists or links.";
  private readonly link: EchoLink;
  private readonly store: Store;
  private readonly host: string;
  private readonly owner?: string;
  private readonly device?: string;
  private readonly room?: string;
  private readonly apiKey?: string;
  private readonly voice: string;
  private readonly liveModel: string;
  private announcement?: AbortController;
  private readonly language: string;
  private readonly idleSeconds: number;
  private readonly dailyMinutes: number;
  private readonly bargeInLevel: number;
  private readonly threshold: number;
  private readonly ownerCapabilities: string[];
  private readonly guestCapabilities: string[];
  private readonly guestBlockedDomains: string[];
  private embed?: Embed;
  private recognition: VoiceEchoStatus["recognition"] = "loading";
  private conversation?: Conversation;
  private enrolment?: Enrolment;
  private lastVoice?: VoiceEchoStatus["lastVoice"];
  private lastError?: string;
  private playedAt = 0;
  private resolveStopped?: () => void;

  constructor(private readonly options: VoiceEchoOptions) {
    this.host = options.host?.trim() ?? "";
    this.apiKey = options.apiKey?.trim() || options.env?.get("OPENAI_API_KEY")?.trim();
    this.voice = options.voice?.trim() || "marin";
    this.liveModel = options.liveModel?.trim() || LIVE_MODEL;
    this.device = routeName(options.device, "device");
    this.room = routeName(options.room, "room");

    const owner = options.ownerId?.trim();

    if (owner && owner.length <= 96 && !/\p{C}/u.test(owner)
      && !/^(?:guest|anon|anonymous|unknown)$|^plaios-session:/i.test(owner)) {
      this.owner = owner;
    }

    if (!this.host) {
      throw new Error("voice-echo needs the Echo's address (host)");
    }

    if (!options.system2 || !options.capabilityDiscovery) {
      throw new Error("voice-echo needs a System 2 model and capability discovery");
    }

    this.language = options.language?.trim().toLowerCase() || "it";

    if (!/^[a-z]{2}$/.test(this.language)) {
      throw new Error(`language must be an ISO-639-1 code such as "it": "${options.language}"`);
    }

    this.idleSeconds = numberOption("idleSeconds", options.idleSeconds, 10, 3, 120);
    this.dailyMinutes = numberOption("dailyMinutes", options.dailyMinutes, 60, 0, 1440);
    this.bargeInLevel = numberOption("bargeInLevel", options.bargeInLevel, 0.02, 0, 1);
    this.threshold = numberOption("speakerThreshold", options.speakerThreshold, 0.6, 0.3, 1);
    this.ownerCapabilities = idList(options.ownerCapabilities ?? "*");
    this.guestCapabilities = idList(options.guestCapabilities ?? GUEST_CAPABILITIES);
    // An empty text keeps the block: only "none" lifts it.
    this.guestBlockedDomains = idList(options.guestBlockedDomains?.trim().toLowerCase() || GUEST_BLOCKED_DOMAINS);
    this.store = new Store(this.dataPath("state.json"));
    this.link = new EchoLink(this.host, numberOption("port", options.port, 16700, 1, 65535), {
      onEvent: (event) => this.receive(event),
      onDisconnected: () => this.disconnected(),
    });
  }

  // The runtime listener is unused: spoken requests need this package's own permissions and a streamed answer.
  async start(_listener: InputListener): Promise<void> {
    void this.loadRecognition();
    this.link.start();
    await new Promise<void>((resolve) => { this.resolveStopped = resolve; });
  }

  async stop(): Promise<void> {
    this.conversation?.close();
    this.announcement?.abort();
    this.link.stop();
    this.resolveStopped?.();
  }

  async write(content: OutputContent): Promise<void> {
    const text = (await collect(content)).trim();

    if (!text) return;

    if (this.conversation) {
      this.conversation.announce(text);
      return;
    }

    await this.speak(text);
  }

  microfrontendData() {
    return {
      status: () => this.status(),
      enrol: () => this.startEnrolment(),
      cancelEnrolment: () => this.cancelEnrolment(),
      deleteProfile: () => this.deleteProfile(),
    };
  }

  private async status(): Promise<VoiceEchoStatus> {
    const manifests = await this.options.capabilityDiscovery.discover({});

    return {
      connection: this.link.isConnected ? "connected" : "connecting",
      host: this.host,
      isTalking: Boolean(this.conversation),
      minutesToday: Math.round(this.store.secondsToday / 6) / 10,
      dailyMinutes: this.dailyMinutes,
      lastError: this.link.lastError ?? this.lastError,
      recognition: this.recognition,
      enrolledAt: this.store.profile?.enrolledAt,
      enrolment: this.enrolmentState(),
      enrolmentSeconds: speechSeconds(Buffer.concat(this.enrolment?.chunks ?? [])),
      threshold: this.threshold,
      ownerConfigured: Boolean(this.owner),
      device: this.device,
      room: this.room,
      lastVoice: this.lastVoice,
      ownerCapabilities: this.ownerCapabilities,
      guestCapabilities: this.guestCapabilities,
      guestBlockedDomains: this.guestBlockedDomains,
      capabilities: manifests.map((manifest) => ({
        id: manifest.id,
        description: manifest.description,
        ownerOnly: isDisplay(manifest),
      })),
    };
  }

  private async loadRecognition(): Promise<void> {
    try {
      this.embed = await loadEmbedder(this.dataPath("speaker.onnx"));
      this.recognition = "ready";
    } catch (error) {
      this.recognition = "failed";
      this.fail(error);
    }
  }

  private receive(event: WyomingEvent): void {
    switch (event.type) {
      case "run-pipeline":
        return this.wake();
      case "audio-chunk":
        return this.hear(event.payload);
      case "played":
        this.playedAt = Date.now();
    }
  }

  private wake(): void {
    this.announcement?.abort();

    if (Date.now() - this.playedAt < STALE_RUN_MS) {
      this.link.send("error", QUIET_END);
      return;
    }

    if (this.enrolmentState() === "waiting") {
      this.enrolment = { expiresAt: Date.now() + ENROLMENT_RECORDING_MS, chunks: [] };
      this.link.send("audio-start", AUDIO_FORMAT);
      return;
    }

    // A recording the Echo abandoned halfway must not swallow this conversation.
    this.enrolment = undefined;

    // A new wake word during a conversation means the Echo has already dropped the old one.
    this.conversation?.close();

    if (this.store.secondsToday >= this.dailyMinutes * 60) {
      this.lastError = "Today's minutes are used up";
      this.link.send("error", { text: this.lastError, code: "voice-echo-daily-limit" });
      return;
    }

    this.openConversation();
  }

  private hear(pcm: Buffer): void {
    if (this.enrolment?.chunks) {
      this.record(this.enrolment.chunks, pcm);
      return;
    }

    this.conversation?.hear(pcm);
  }

  private openConversation(): void {
    const { apiKey } = this;

    if (!apiKey) {
      this.lastError = "voice-echo needs an OpenAI API key";
      this.link.send("error", { text: this.lastError, code: "voice-echo-failed" });
      return;
    }

    const sessionId = `voice-echo-${randomUUID()}`;
    let countedSeconds = 0;
    const conversation: Conversation = new Conversation({
      idleSeconds: this.idleSeconds,
      bargeInLevel: this.bargeInLevel,
      openLive: (handlers) => new LiveSession({
        apiKey,
        model: this.liveModel,
        voice: this.voice,
        profile: this.options.profile,
        instructions: this.liveInstructions(),
        ...handlers,
      }),
      send: (type, data, payload) => this.link.send(type, data, payload),
      isOwnerSpeaking: (pcm) => this.isOwnerSpeaking(pcm),
      carryOut: (request) => this.carryOut(request, sessionId),
      onUsage: (seconds) => {
        if (seconds <= countedSeconds) return;

        this.store.addSeconds(seconds - countedSeconds);
        countedSeconds = seconds;

        if (this.store.secondsToday >= this.dailyMinutes * 60) conversation.close();
      },
      onClosed: (utterances, error) => {
        this.lastError = error;
        this.conversation = undefined;
        void this.remember(utterances, sessionId).catch(() => this.fail("Could not save conversation history"));
      },
    });
    this.conversation = conversation;
  }

  private liveInstructions(): string {
    const language = new Intl.DisplayNames(["en"], { type: "language" }).of(this.language) ?? this.language;

    return [
      PERSONALITY,
      `Always speak ${language}, with a native accent, unless the person clearly switches language.`,
      this.language === "it" && this.options.profile === MORBIDA && ITALIAN_VOICE,
      this.options.instructions?.trim(),
    ].filter(Boolean).join("\n\n");
  }

  /** Anything but a clear match is a guest: no profile, no model, too little speech, or a different voice. */
  private isOwnerSpeaking(pcm: Buffer): boolean {
    const { profile } = this.store;

    if (!this.owner || !this.embed || !profile) return false;

    const score = scoreSpeaker(this.embed, profile.print, pcm);
    const isOwner = score !== undefined && score >= this.threshold;
    this.lastVoice = { at: new Date().toISOString(), score, isOwner };

    return isOwner;
  }

  private async carryOut(request: SpokenRequest, sessionId: string): Promise<void> {
    const ownerId = request.isOwner ? this.owner : undefined;

    await runDelegate({
      text: request.text,
      conversation: request.conversation,
      signal: request.signal,
      onText: request.onText,
      system2: this.options.system2,
      discovery: this.options.capabilityDiscovery,
      allowed: ownerId ? this.ownerCapabilities : this.guestCapabilities,
      blockedDomains: ownerId ? [] : this.guestBlockedDomains,
      language: this.language,
      ownerId,
      device: this.device,
      room: this.room,
      sessionId: ownerId ? sessionId : `${sessionId}-guest`,
    });
  }

  /** Same chat-history shape the message runtime writes. Guests' turns are not the owner's memories. */
  private async remember(utterances: readonly Utterance[], sessionId: string): Promise<void> {
    if (!this.owner || !this.options.memory) return;

    let isOwnersTurn = false;

    for (const { role, text, isOwner } of utterances) {
      if (role === "user") isOwnersTurn = isOwner;

      if (!isOwnersTurn || !text.trim()) continue;

      await this.options.memory.remember({
        id: `chat-${role}-${randomUUID()}`,
        kind: "working",
        content: text.trim(),
        createdAt: new Date(),
        userId: this.owner,
        sessionId,
        metadata: { namespace: "chat-history", role, channel: this.channel },
      });
    }
  }

  private async speak(text: string): Promise<void> {
    if (!this.link.isConnected) {
      throw new Error("The Echo is not connected");
    }

    if (!this.apiKey) {
      throw new Error("voice-echo needs an OpenAI API key");
    }

    if (this.announcement || this.enrolment?.chunks) {
      throw new Error("The Echo is busy");
    }

    const controller = new AbortController();
    this.announcement = controller;

    try {
      const pcm = this.voice.startsWith("voice_") || this.options.profile === MORBIDA
        ? await renderAnnouncement({
          apiKey: this.apiKey,
          model: this.liveModel,
          voice: this.voice,
          profile: this.options.profile,
          language: this.language,
          text,
          secondsLeft: this.dailyMinutes * 60 - this.store.secondsToday,
          onUsage: (seconds) => this.store.addSeconds(seconds),
          signal: controller.signal,
        })
        : await this.synthesize(text, controller.signal);
      controller.signal.throwIfAborted();

      if (!this.link.isConnected) {
        throw new Error("The Echo is not connected");
      }

      const chunkBytes = LIVE_RATE * 2 / 10;
      this.link.send("audio-start", PLAYBACK_FORMAT);

      for (let start = 0; start < pcm.length; start += chunkBytes) {
        this.link.send("audio-chunk", PLAYBACK_FORMAT, pcm.subarray(start, start + chunkBytes));
      }

      this.link.send("audio-stop");
    } finally {
      this.announcement = undefined;
    }
  }

  private async synthesize(text: string, signal: AbortSignal): Promise<Buffer> {
    const response = await fetch(SPEECH_URL, {
      signal,
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini-tts",
        voice: this.voice,
        input: text,
        response_format: "pcm",
      }),
    });

    if (!response.ok) {
      throw new Error(`OpenAI speech failed (${response.status})`);
    }

    return Buffer.from(await response.arrayBuffer());
  }

  private startEnrolment(): { error?: string } {
    if (!this.embed) return { error: "Voice recognition is not ready yet" };

    if (!this.link.isConnected) return { error: "The Echo is not connected" };

    this.enrolment = { expiresAt: Date.now() + ENROLMENT_WAIT_MS };

    return {};
  }

  // The page needs an answer it can parse, so these return an object.
  private cancelEnrolment(): object {
    if (this.enrolment?.chunks) this.link.send("audio-stop");

    this.enrolment = undefined;

    return {};
  }

  private deleteProfile(): object {
    this.store.profile = undefined;
    this.conversation?.close();
    this.lastVoice = undefined;

    return {};
  }

  private enrolmentState(): VoiceEchoStatus["enrolment"] {
    if (!this.enrolment || Date.now() > this.enrolment.expiresAt) return "off";

    return this.enrolment.chunks ? "recording" : "waiting";
  }

  private record(chunks: Buffer[], pcm: Buffer): void {
    chunks.push(pcm);
    // The Echo stops listening after 30 seconds without a reply; silence counts as one.
    this.link.send("audio-chunk", AUDIO_FORMAT, Buffer.alloc(pcm.length));
    const recording = Buffer.concat(chunks);

    if (this.enrolmentState() === "recording" && speechSeconds(recording) < ENROLMENT_SECONDS) return;

    this.enrolment = undefined;
    this.link.send("audio-stop");
    const print = this.embed && createProfile(this.embed, recording);

    if (!print) {
      this.lastError = "Not enough speech was recorded: try again, closer to the Echo";
      return;
    }

    this.lastError = undefined;
    this.store.profile = { print, enrolledAt: new Date().toISOString() };
  }

  private disconnected(): void {
    this.announcement?.abort();
    this.conversation?.close();

    if (this.enrolment?.chunks) this.enrolment = undefined;
  }

  private fail(error: unknown): void {
    this.lastError = error instanceof Error ? error.message : String(error);
    console.warn(`[voice-echo] ${this.lastError}`);
  }

  private dataPath(file: string): string {
    return join(this.options.cwd ?? process.cwd(), DATA_DIRECTORY, file);
  }
}

function routeName(value: string | undefined, field: string): string | undefined {
  const name = value?.trim();

  if (!name) return;

  if (name.length > 96 || /\p{C}/u.test(name)) {
    throw new Error(`Echo ${field} must be a short label without control characters`);
  }

  return name;
}

function numberOption(name: string, value: number | string | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined || value === "") return fallback;

  const number = Number(value);

  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new Error(`${name} must be a number from ${minimum} to ${maximum}`);
  }

  return number;
}

/** "none" and an empty text both mean no capability. */
function idList(value: string): string[] {
  return value.split(",").map((id) => id.trim()).filter((id) => id && id !== "none");
}

async function collect(content: OutputContent): Promise<string> {
  if (typeof content === "string") return content;

  let text = "";

  for await (const delta of content) text += delta;

  return text;
}
