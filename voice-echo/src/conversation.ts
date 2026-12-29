import { LIVE_RATE } from "@plaios/voice-profile/profile";
import { AudioHistory, level, RATE } from "./audio.js";
import type { LiveSession, LiveSessionOptions, Transcript } from "./live-session.js";

const HISTORY_MS = 60_000;
/** A pause this long between two pieces of transcript starts a new utterance. */
const UTTERANCE_GAP_MS = 1_500;
/** Transcript times trail the audio, so the voice check starts earlier than the first word's time. */
const TRANSCRIPT_LAG_MS = 1_500;
const TRANSCRIPT_TAIL_MS = 200;
/** The last words of a request may arrive just after the request itself. */
const TRANSCRIPT_SETTLE_MS = 250;
/** How long the room still rings with the reply after its last sound. */
const ROOM_TAIL_MS = 300;
/** Absorbs network jitter, so the reply does not stutter. */
const PLAYBACK_CUSHION_MS = 150;
const AUDIBLE_LEVEL = 0.005;
const IDLE_CHECK_MS = 500;
/** A television can keep a conversation alive; this ends it anyway. */
const MAX_CONVERSATION_MS = 10 * 60_000;
const CONTEXT_LINES = 12;

export interface Utterance {
  role: "user" | "assistant";
  text: string;
  startMs: number;
  endMs: number;
  /** Whether the voice was recognised as the owner's; always false for the assistant. */
  isOwner: boolean;
}

export interface SpokenRequest {
  text: string;
  isOwner: boolean;
  conversation: string;
  signal: AbortSignal;
  onText(text: string): void;
}

export interface ConversationOptions {
  idleSeconds: number;
  bargeInLevel: number;
  openLive(handlers: Pick<LiveSessionOptions, "onAudio" | "onUserText" | "onAssistantText" | "onDelegation" | "onUsage" | "onClosed">): LiveSession;
  send(type: string, data?: Record<string, unknown>, payload?: Buffer): void;
  isOwnerSpeaking(pcm: Buffer): boolean;
  carryOut(request: SpokenRequest): Promise<void>;
  onUsage(seconds: number): void;
  onClosed(utterances: readonly Utterance[], error?: string): void;
}

/** From the wake word to the silence that ends it: the Echo's microphone and speaker joined to one live session. */
export class Conversation {
  private readonly live: LiveSession;
  private readonly heard = new AudioHistory(HISTORY_MS);
  private readonly utterances: Utterance[] = [];
  private readonly delegations = new Set<string>();
  private turn = new AbortController();
  private readonly idleTimer: NodeJS.Timeout;
  private readonly openedAt = Date.now();
  private activeAt = Date.now();
  private audibleAt = 0;
  private checkedUntilMs = 0;
  private runningRequests = 0;
  private isUtteranceOpen = false;
  private hasPlayed = false;
  private isClosed = false;

  constructor(private readonly options: ConversationOptions) {
    this.live = options.openLive({
      onAudio: (pcm) => this.play(pcm),
      onUserText: (transcript) => this.addUserText(transcript),
      onAssistantText: (transcript) => this.addAssistantText(transcript),
      onDelegation: (id) => void this.carryOut(id),
      onUsage: options.onUsage,
      onClosed: (error) => this.end(error),
    });
    this.idleTimer = setInterval(() => this.closeWhenIdle(), IDLE_CHECK_MS);
  }

  hear(pcm: Buffer): void {
    if (this.isClosed) return;

    const isReplyAudible = Date.now() - this.audibleAt < ROOM_TAIL_MS;
    // The Echo hears its own reply: only a voice clearly louder than that may interrupt it.
    const audio = isReplyAudible && level(pcm) < this.options.bargeInLevel ? Buffer.alloc(pcm.length) : pcm;

    this.heard.append(audio);
    this.live.appendAudio(audio);
  }

  /** Says something that was not asked for, such as an announcement. */
  announce(text: string): void {
    this.live.comment(text, null);
    this.activeAt = Date.now();
  }

  close(): void {
    this.live.close();
    this.end();
  }

  private play(pcm: Buffer): void {
    if (this.isClosed) return;

    if (!this.hasPlayed) {
      this.hasPlayed = true;
      this.options.send("audio-start", PLAYBACK_FORMAT);
      this.options.send("audio-chunk", PLAYBACK_FORMAT, Buffer.alloc(PLAYBACK_CUSHION_MS * LIVE_RATE * 2 / 1000));
    }

    this.options.send("audio-chunk", PLAYBACK_FORMAT, pcm);

    if (level(pcm) < AUDIBLE_LEVEL) return;

    this.audibleAt = Date.now() + PLAYBACK_CUSHION_MS;
    this.activeAt = Date.now();
  }

  private addUserText(transcript: Transcript): void {
    if (this.isClosed) return;

    this.activeAt = Date.now();
    const current = this.lastOf("user");
    const continues = this.isUtteranceOpen && transcript.startMs - (current?.endMs ?? 0) <= UTTERANCE_GAP_MS;

    // A stray space or full stop is neither a new utterance nor a reason to keep the old one going.
    if (!/[\p{L}\p{N}]/u.test(transcript.text)) {
      if (current) current.text += transcript.text;

      return;
    }

    if (current && continues) {
      current.text += transcript.text;
      current.endMs = transcript.endMs;
      return;
    }

    this.closeUtterance();

    if (current) {
      this.turn.abort();
      this.turn = new AbortController();
    }

    this.isUtteranceOpen = true;
    this.utterances.push({ role: "user", ...transcript, isOwner: false });
  }

  private addAssistantText(transcript: Transcript): void {
    if (this.isClosed) return;

    const last = this.utterances.at(-1);

    if (last?.role === "assistant") {
      last.text += transcript.text;
      last.endMs = transcript.endMs;
      return;
    }

    this.utterances.push({ role: "assistant", ...transcript, isOwner: false });
  }

  /** Decides who spoke, once, when the utterance is over. */
  private closeUtterance(): void {
    const utterance = this.lastOf("user");

    if (!utterance || !this.isUtteranceOpen) return;

    this.isUtteranceOpen = false;

    // The lag allowance must never authenticate a short interruption with the previous speaker's audio.
    const start = Math.max(this.checkedUntilMs, utterance.startMs - TRANSCRIPT_LAG_MS);
    this.checkedUntilMs = Math.max(start, utterance.endMs + TRANSCRIPT_TAIL_MS);
    const audio = this.heard.slice(start, this.checkedUntilMs);
    utterance.isOwner = this.options.isOwnerSpeaking(audio);
  }

  private async carryOut(delegationId: string): Promise<void> {
    if (this.isClosed || this.delegations.has(delegationId)) return;

    this.delegations.add(delegationId);
    const { signal } = this.turn;
    this.runningRequests += 1;

    try {
      await new Promise((resolve) => setTimeout(resolve, TRANSCRIPT_SETTLE_MS));

      if (signal.aborted || !this.isUtteranceOpen) return;

      this.closeUtterance();
      const utterance = this.lastOf("user");

      if (!utterance) return;

      await this.options.carryOut({
        text: utterance.text.trim(),
        isOwner: utterance.isOwner,
        conversation: this.contextFor(utterance),
        signal,
        onText: (text) => {
          if (!signal.aborted) this.live.comment(text, delegationId);
        },
      });
    } catch {
      if (signal.aborted) return;

      this.live.comment("The request failed because of a technical problem. Nothing is confirmed as done.", delegationId);
    } finally {
      this.runningRequests -= 1;
      this.activeAt = Date.now();
    }
  }

  /**
   * What was said before, by this speaker only: a stranger's words must not steer the owner's tools,
   * and the owner's answers must not reach a stranger.
   */
  private contextFor(request: Utterance): string {
    const lines: string[] = [];
    let isSameSpeaker = false;

    for (const utterance of this.utterances.slice(0, this.utterances.indexOf(request))) {
      if (utterance.role === "user") isSameSpeaker = utterance.isOwner === request.isOwner;

      if (!isSameSpeaker) continue;

      lines.push(`${utterance.role === "user" ? "Person" : "Assistant"}: ${utterance.text.trim()}`);
    }

    return lines.slice(-CONTEXT_LINES).join("\n");
  }

  private lastOf(role: Utterance["role"]): Utterance | undefined {
    return this.utterances.findLast((utterance) => utterance.role === role);
  }

  private closeWhenIdle(): void {
    const isTooLong = Date.now() - this.openedAt > MAX_CONVERSATION_MS;
    const isIdle = !this.runningRequests && Date.now() - this.activeAt > this.options.idleSeconds * 1000;

    if (isTooLong || isIdle) this.close();
  }

  private end(error?: string): void {
    if (this.isClosed) return;

    this.closeUtterance();
    this.isClosed = true;
    clearInterval(this.idleTimer);
    this.turn.abort();
    this.releaseEcho(error);
    this.options.onClosed(this.utterances, error);
  }

  /** Hands the Echo back to its wake word. */
  private releaseEcho(error?: string): void {
    if (this.hasPlayed) {
      this.options.send("audio-stop");
      return;
    }

    this.options.send("error", error ? { text: error, code: "voice-echo-failed" } : QUIET_END);
  }
}

export const AUDIO_FORMAT = { rate: RATE, width: 2, channels: 1 };
export const PLAYBACK_FORMAT = { ...AUDIO_FORMAT, rate: LIVE_RATE };

/** The code the Echo takes as "nobody spoke": it goes back to the wake word without an error sound. */
export const QUIET_END = { text: "Conversation ended", code: "stt-no-text-recognized" };
