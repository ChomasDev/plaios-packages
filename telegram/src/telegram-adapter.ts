import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import type {
  Capability,
  CapabilityExecutionContext,
  InputInterface,
  InputListener,
  InputMessage,
  OutputContent,
  OutputInterface,
} from "@plaios/core/domain";

import { TelegramMessageStore } from "./message-store.js";
import type { StoredMessageKind } from "./message-store.js";
import { TelegramInbox } from "./inbox.js";
import { TelegramOutbox, type TelegramTurn } from "./outbox.js";
import { progressDocs, progressManifest, sendProgress } from "./progress.js";
import { TelegramApi, TelegramRateLimit } from "./telegram-api.js";
import { OpenAiTranscriber } from "./transcriber.js";
import type {
  TelegramAdapterOptions,
  TelegramMessage,
} from "./types.js";

const DEFAULT_MAX_IMAGE_BYTES = 10 * 1_024 * 1_024;
const TYPING_INTERVAL_MS = 4_000;
// The Bot API refuses getFile for anything larger, so this is also the ceiling for maxAudioBytes.
const MAX_BOT_DOWNLOAD_BYTES = 20 * 1_024 * 1_024;
const DEFAULT_MAX_AUDIO_SECONDS = 600;
const DEFAULT_TRANSCRIPTION_TIMEOUT_SECONDS = 60;
const REPLY_CONTEXT_LIMIT = 1_500;
const DEFAULT_PHOTO_DIRECTORY = ".agent-os/data/telegram/photos";
const DEFAULT_PHOTO_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_INPUT_DEBOUNCE_MS = 1_500;
const DEFAULT_MAX_BUBBLES = 3;

/** Telegram long-polling input and correlated output adapter. */
export class TelegramAdapter implements InputInterface, OutputInterface, Capability<{ text: string }> {
  readonly channel = "telegram" as const;
  readonly manifest = progressManifest;
  readonly instructions: string;
  readonly description =
    "The Telegram chat that originated this message or the configured chat";

  private readonly api: TelegramApi;
  private readonly chatId: string;
  private readonly contexts = new AsyncLocalStorage<TelegramTurn>();
  private readonly inbox: TelegramInbox;
  private readonly outbox: TelegramOutbox;
  private readonly debounceMs: number;
  private readonly maxBubbles: number;
  private readonly sessions = new Map<string, string>();
  private readonly pollTimeoutSeconds: number;
  private readonly maxImageBytes: number;
  private readonly photoDirectory: string;
  private readonly photoRetentionDays: number;
  private readonly userIdMap: ReadonlyMap<string, string>;
  private readonly store: TelegramMessageStore;
  private readonly transcriber?: OpenAiTranscriber;
  private readonly maxAudioBytes: number;
  private readonly maxAudioSeconds: number;
  private readonly onError?: TelegramAdapterOptions["onError"];
  private abort?: AbortController;
  private lastPolledAt?: string;
  private lastTurnFinishedAt = 0;
  private pollFailed = false;
  private receivedCount = 0;

  constructor(options: TelegramAdapterOptions) {
    const botToken = requireOption(options.botToken, "botToken");
    this.chatId = requireOption(options.chatId, "chatId");
    const fetch = options.fetch ?? globalThis.fetch;
    this.api = new TelegramApi(botToken, fetch);
    this.pollTimeoutSeconds = boundedInteger(options.pollTimeoutSeconds, 25, 0, 60);
    this.debounceMs = boundedInteger(options.inputDebounceMs, DEFAULT_INPUT_DEBOUNCE_MS, 0, 5_000);
    this.maxBubbles = boundedInteger(options.maxReplyBubbles, DEFAULT_MAX_BUBBLES, 1, 6);
    this.instructions = [
      "Use conversational plain text in the user's language. No markdown, tables or code fences.",
      this.maxBubbles > 1
        ? `Reply as in a real Telegram chat. Keep simple answers in one message. For distinct ideas, write 2–${this.maxBubbles} short self-contained messages separated by a blank line. Each blank line sends a new message. Keep a list with its introduction using single line breaks. No message numbers or filler.`
        : "Use a single concise message. Use lines starting with a dash for lists.",
    ].join(" ");
    // The part before ':' is the public bot id. Never persist the bot token.
    const botId = /^(\d+):/.exec(botToken)?.[1] ?? "bot";
    this.inbox = new TelegramInbox(this.chatId, `${botId}:${this.chatId}`, this.debounceMs, options.database);
    this.outbox = new TelegramOutbox({
      api: this.api,
      chatId: this.chatId,
      maxBubbles: this.maxBubbles,
      delayMs: boundedInteger(options.bubbleDelayMs, this.chatId.startsWith("-") ? 3_100 : 1_100, 0, 10_000),
      silentFollowups: options.silentFollowups ?? true,
      sent: async (sent, text, sessionId) => {
        if (sent?.message_id === undefined) return;
        await this.remember({
          chatId: this.chatId,
          messageId: sent.message_id,
          role: "assistant",
          kind: "text",
          text,
          sessionId: sessionId ?? this.sessions.get(this.chatId),
          createdAt: sent.date ? new Date(sent.date * 1_000) : new Date(),
        });
      },
    });
    this.maxImageBytes = positiveInteger(
      options.maxImageBytes,
      DEFAULT_MAX_IMAGE_BYTES,
    );
    this.photoDirectory = resolve(
      options.photoDirectory?.trim() || DEFAULT_PHOTO_DIRECTORY,
    );
    this.photoRetentionDays = positiveInteger(
      options.photoRetentionDays,
      DEFAULT_PHOTO_RETENTION_DAYS,
    );
    this.userIdMap = parseUserIdMap(options.userIdMap);
    this.store = new TelegramMessageStore(options.database);
    this.maxAudioBytes = Math.min(
      positiveInteger(options.maxAudioBytes, MAX_BOT_DOWNLOAD_BYTES),
      MAX_BOT_DOWNLOAD_BYTES,
    );
    this.maxAudioSeconds = positiveInteger(
      options.maxAudioSeconds,
      DEFAULT_MAX_AUDIO_SECONDS,
    );
    const openaiApiKey = options.openaiApiKey?.trim();
    this.transcriber = openaiApiKey
      ? new OpenAiTranscriber({
          apiKey: openaiApiKey,
          fetch,
          model: options.transcriptionModel,
          language: options.transcriptionLanguage,
          timeoutMs:
            positiveInteger(
              options.transcriptionTimeoutSeconds,
              DEFAULT_TRANSCRIPTION_TIMEOUT_SECONDS,
            ) * 1_000,
        })
      : undefined;
    this.onError = options.onError;
  }

  async start(listener: InputListener): Promise<void> {
    if (this.abort) throw new Error("Telegram listener is already running");
    const controller = new AbortController();
    this.abort = controller;
    try {
      await this.prunePhotos();
      await this.inbox.open();
      // Pulling updates must not wait for inference. Only the consumer touches
      // sessions and the agent, so /new and replies cannot overtake a turn.
      await Promise.all([
        this.poll(controller.signal).finally(() => this.inbox.close()),
        this.consume(listener).finally(() => controller.abort()),
      ]);
    } finally {
      controller.abort();
      this.abort = undefined;
    }
  }

  async stop(): Promise<void> {
    // start() drains accepted work. A listener may itself await stop().
    this.abort?.abort();
  }

  write(content: OutputContent): Promise<void> {
    return this.outbox.write(content, this.contexts.getStore());
  }

  execute(input: { text: string }, context: CapabilityExecutionContext) {
    return sendProgress(input, context, this.contexts.getStore(), (text, turn) => this.outbox.progress(text, turn));
  }

  docs() { return progressDocs; }

  uiComponents() { return []; }

  microfrontendData() {
    return {
      connected: Boolean(this.abort && !this.abort.signal.aborted && !this.pollFailed),
      lastPolledAt: this.lastPolledAt,
      waiting: this.inbox.waiting,
      receivedCount: this.receivedCount,
      inputDebounceMs: this.debounceMs,
      sentCount: this.outbox.sentCount,
      lastSentAt: this.outbox.lastSentAt,
      maxReplyBubbles: this.maxBubbles,
      ...this.outbox.settings,
    };
  }

  private async poll(signal: AbortSignal): Promise<void> {
    let failures = 0;
    while (!signal.aborted) {
      let pauseMs = 0;
      try {
        if (!this.inbox.capacity) {
          // Leave excess work at Telegram until we have room to acknowledge it.
          pauseMs = 250;
        } else {
          const started = Date.now();
          const offset = this.inbox.offset;
          const updates = await this.api.getUpdates(
            offset,
            this.pollTimeoutSeconds,
            this.inbox.capacity,
            AbortSignal.any([signal, AbortSignal.timeout((this.pollTimeoutSeconds + 15) * 1_000)]),
          );
          await this.inbox.accept(updates);
          this.lastPolledAt = new Date().toISOString();
          this.pollFailed = false;
          failures = 0;
          if (offset === this.inbox.offset && Date.now() - started < 100) pauseMs = 100;
        }
      } catch (error) {
        if (signal.aborted) return;
        this.pollFailed = true;
        await this.reportError(error);
        pauseMs = error instanceof TelegramRateLimit
          ? error.retryMs
          : Math.min(30_000, 1_000 * 2 ** failures++);
      }
      if (pauseMs) await wait(pauseMs, undefined, { signal }).catch(() => {});
    }
  }

  private async consume(listener: InputListener): Promise<void> {
    for (;;) {
      const messages = await this.inbox.next();
      if (!messages) return;
      this.receivedCount += messages.length;
      try {
        await this.handleMessages(messages, listener);
      } catch (error) {
        await this.reportError(error);
      }
    }
  }

  /** One message, a burst from one sender, or all the photos in one album. */
  private async handleMessages(
    messages: readonly TelegramMessage[],
    listener: InputListener,
  ): Promise<void> {
    const first = messages[0];
    if (!first) {
      return;
    }

    // In an album only one photo carries the caption; it stands for the whole album.
    const message = messages.find((item) => item.caption?.trim()) ?? first;
    const chatId = String(message.chat.id);
    const threadId = message.is_topic_message ? message.message_thread_id : undefined;
    const sessionKey = threadId === undefined ? chatId : `${chatId}:${threadId}`;
    const reset = (message.text || message.caption)?.trim() === "/new";
    if (reset) this.sessions.set(sessionKey, createSessionId(chatId));
    const sessionId = this.session(sessionKey);
    const turn: TelegramTurn = {
      sessionId, threadId, inputId: `telegram-${message.message_id}`, active: true,
    };
    try {
      await this.contexts.run(turn, async () => {
        if (reset) return this.write("Started a new conversation.");
        await this.receive(messages, message, turn, listener);
      });
    } finally {
      turn.active = false;
    }
  }

  private async receive(
    messages: readonly TelegramMessage[],
    message: TelegramMessage,
    turn: TelegramTurn,
    listener: InputListener,
  ): Promise<void> {
    const typed = messages.map((item) => item.text?.trim()).filter(Boolean).join("\n");
    const caption = message.caption?.trim();
    const photos = messages.flatMap((item) => {
      const photo = item.photo?.at(-1);
      return photo ? [{ message: item, photo }] : [];
    });
    const audio = audioOf(message);

    if (!typed && !caption && photos.length === 0 && !audio) {
      return;
    }

    const { sessionId } = turn;
    const chatId = this.chatId;
    const sentAt = new Date(message.date * 1_000);
    let transcript: string | undefined;
    if (audio) {
      transcript = await this.transcribe(audio);
      if (transcript === undefined) {
        return;
      }
      await this.remember({
        chatId,
        messageId: message.message_id,
        role: "user",
        kind: audio.kind,
        text: transcript,
        sessionId,
        createdAt: sentAt,
      });
    }

    const body =
      audio && transcript !== undefined
        ? [`[${audio.description}, transcribed]`, transcript, caption ? `Caption: ${caption}` : ""]
            .filter(Boolean)
            .join("\n")
        : typed || caption || (photos.length > 1 ? `Describe these ${photos.length} images.` : "Describe this image.");
    const reply = await this.replyContext(chatId, message);

    const telegramUserId = message.from
      ? String(message.from.id)
      : undefined;
    const saved: SavedPhoto[] = [];

    for (const { message: item, photo } of photos) {
      try {
        saved.push(await this.savePhoto(item, photo.file_id));
      } catch (error) {
        await this.reportError(error);
        await this.notify("I could not download that image safely. Please try a smaller JPEG or PNG.");
        return;
      }
    }

    // Replying to a photo later must still say where it is; the caption comes from the replied message itself.
    for (const [index, photo] of saved.entries()) {
      const item = photos[index]!.message;
      await this.remember({
        chatId,
        messageId: item.message_id,
        role: "user",
        kind: "photo",
        text: `Saved at ${photo.path}`,
        sessionId,
        createdAt: new Date(item.date * 1_000),
      });
    }

    const text = [reply?.text, body, photoNote(saved)].filter(Boolean).join("\n\n");

    const input: InputMessage = {
      id: turn.inputId,
      channel: this.channel,
      sessionId,
      userId: telegramUserId
        ? this.userIdMap.get(telegramUserId) ?? telegramUserId
        : undefined,
      text,
      attachments: saved.length
        ? saved.map(({ path, mediaType }) => ({ type: "image" as const, path, mediaType }))
        : undefined,
      // The host sorts memory by createdAt. A follow-up typed during an earlier
      // reply belongs after that reply, even if its Telegram timestamp is older.
      createdAt: new Date(Math.max(sentAt.getTime(), this.lastTurnFinishedAt + 1)),
      metadata: {
        preferredOutputChannel: this.channel,
        telegramSentAt: sentAt.toISOString(),
        chatId,
        messageId: message.message_id,
        telegramUserId,
        hasPhoto: photos.length > 0,
        telegramPhotoFileId: photos[0]?.photo.file_id,
        ...(saved.length ? { photoPaths: saved.map(({ path }) => path) } : {}),
        ...(message.media_group_id ? { mediaGroupId: message.media_group_id } : {}),
        ...(messages.length > 1 ? { messageIds: messages.map((item) => item.message_id) } : {}),
        ...(turn.threadId !== undefined ? { messageThreadId: turn.threadId } : {}),
        ...(audio
          ? {
              hasAudio: true,
              telegramAudioKind: audio.kind,
              audioDurationSeconds: audio.duration,
              transcribed: true,
            }
          : {}),
        ...reply?.metadata,
      },
    };

    try {
      turn.userId = input.userId;
      await this.withTyping(() => listener(input));
    } catch (error) {
      await this.reportError(error);
      // Provider exceptions can contain private paths, credentials and tool input.
      await this.notify(turn.answered
        ? "The answer was interrupted. You can ask me to continue."
        : "I could not finish that request. Please try again in a moment.");
    } finally {
      this.lastTurnFinishedAt = Date.now();
    }
  }

  /** Keeps the photo on disk: the agent often needs it again in a later turn or a tool. */
  private async savePhoto(message: TelegramMessage, fileId: string): Promise<SavedPhoto> {
    const downloaded = await this.api.downloadFile(fileId, this.maxImageBytes);
    const day = new Date(message.date * 1_000).toISOString().slice(0, 10);
    const path = join(
      this.photoDirectory,
      `${day}-${message.message_id}${extensionFor(downloaded.mediaType)}`,
    );

    await mkdir(this.photoDirectory, { recursive: true, mode: 0o700 });
    await writeFile(path, downloaded.bytes, { mode: 0o600 });
    return { path, mediaType: downloaded.mediaType };
  }

  private async prunePhotos(): Promise<void> {
    const cutoff = Date.now() - this.photoRetentionDays * DAY_MS;
    try {
      for (const name of await readdir(this.photoDirectory)) {
        if (!/^\d{4}-\d{2}-\d{2}-\d+\.(?:jpg|png|webp|gif)$/.test(name)) continue;
        const path = join(this.photoDirectory, name);
        const info = await stat(path);
        if (info.isFile() && info.mtimeMs < cutoff) {
          await rm(path, { force: true });
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        await this.reportError(error);
      }
    }
  }

  /** Returns the transcript, or undefined after telling the user why the audio could not be used. */
  private async transcribe(audio: PendingAudio): Promise<string | undefined> {
    const transcriber = this.transcriber;
    if (!transcriber) {
      await this.notify(
        `I cannot listen to ${audio.article} yet: transcription is not configured (set OPENAI_API_KEY). Please send it as text.`,
      );
      return undefined;
    }
    if (audio.size !== undefined && audio.size > this.maxAudioBytes) {
      await this.notify(
        `That ${audio.label} is too large to transcribe (${megabytes(audio.size)} MB, limit ${megabytes(this.maxAudioBytes)} MB).`,
      );
      return undefined;
    }
    if (audio.duration !== undefined && audio.duration > this.maxAudioSeconds) {
      await this.notify(
        `That ${audio.label} is too long to transcribe (${minutes(audio.duration)}, limit ${minutes(this.maxAudioSeconds)}).`,
      );
      return undefined;
    }

    try {
      const transcript = await this.withTyping(async () => {
        const downloaded = await this.api.downloadFile(
          audio.fileId,
          this.maxAudioBytes,
          audio.label,
          (contentType) => audio.mediaType ?? contentType ?? "application/octet-stream",
        );
        return transcriber.transcribe({
          bytes: downloaded.bytes,
          mediaType: downloaded.mediaType,
          fileName: audioFileName(audio.kind, downloaded.mediaType, downloaded.filePath),
        });
      });
      if (!transcript) {
        await this.notify(`I could not hear any words in that ${audio.label}.`);
        return undefined;
      }
      return transcript;
    } catch (error) {
      await this.reportError(error);
      await this.notify(`I could not transcribe that ${audio.label}. Please try again or send it as text.`);
      return undefined;
    }
  }

  /** Describes the replied-to message so the agent knows what "this" refers to. */
  private async replyContext(
    chatId: string,
    message: TelegramMessage,
  ): Promise<{ text: string; metadata: Record<string, unknown> } | undefined> {
    const replied = message.reply_to_message;
    if (!replied) {
      return undefined;
    }

    const stored = await this.recall(chatId, replied.message_id);
    const role = stored?.role ?? (replied.from?.is_bot ? "assistant" : "user");
    const media = mediaLabel(replied);
    const quote = message.quote?.text?.trim();
    const repliedText = replied.text?.trim();
    const repliedCaption = replied.caption?.trim();
    const lines: string[] = [];

    if (quote) {
      lines.push(`Quoted part: ${truncate(quote)}`);
    } else if (repliedText) {
      lines.push(truncate(repliedText));
    } else {
      if (stored?.text) {
        lines.push(media && media !== "photo" ? `Transcript: ${truncate(stored.text)}` : truncate(stored.text));
      } else if (media && media !== "photo" && media !== "document") {
        lines.push("(no transcript available)");
      }
      if (repliedCaption) {
        lines.push(`Caption: ${truncate(repliedCaption)}`);
      } else if (lines.length === 0) {
        lines.push(`(${media ?? "message"} without text)`);
      }
    }

    const author = role === "assistant" ? "your earlier message" : "an earlier message from the user";
    const header = `[In reply to ${author}${media ? ` (${media})` : ""}, sent ${formatDate(replied.date)}]`;
    return {
      text: [header, ...lines, "[End of replied-to message]"].join("\n"),
      metadata: {
        replyToMessageId: replied.message_id,
        replyToRole: role,
        replyToSessionId: stored?.sessionId,
        replyQuote: Boolean(quote),
      },
    };
  }

  private async remember(message: Parameters<TelegramMessageStore["save"]>[0]): Promise<void> {
    try {
      await this.store.save(message);
    } catch (error) {
      await this.reportError(error);
    }
  }

  private async recall(chatId: string, messageId: number) {
    try {
      return await this.store.find(chatId, messageId);
    } catch (error) {
      await this.reportError(error);
      return undefined;
    }
  }

  private async notify(text: string): Promise<void> {
    await this.write(text).catch((sendError: unknown) => this.reportError(sendError));
  }

  private async withTyping<T>(work: () => T | Promise<T>): Promise<T> {
    const turn = this.contexts.getStore();
    let active = true;
    let inFlight = false;
    const abort = new AbortController();
    const sendTyping = async (): Promise<void> => {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        await this.api.sendTyping(this.chatId, abort.signal, turn?.threadId);
      } catch (error) {
        if (active) await this.reportError(error);
      } finally {
        inFlight = false;
      }
    };

    if (turn) turn.typing = () => void sendTyping();
    void sendTyping();
    const timer = setInterval(() => void sendTyping(), TYPING_INTERVAL_MS);
    try {
      return await work();
    } finally {
      active = false;
      if (turn) turn.typing = undefined;
      clearInterval(timer);
      abort.abort();
    }
  }

  private session(key: string): string {
    const current = this.sessions.get(key) ?? createSessionId(this.chatId);
    this.sessions.set(key, current);
    return current;
  }

  private async reportError(error: unknown): Promise<void> {
    if (!this.onError) {
      console.error("[telegram] Polling or message handling failed:", error);
      return;
    }

    try {
      await this.onError(error);
    } catch (callbackError) {
      console.error("[telegram] Error reporter failed:", callbackError);
      console.error("[telegram] Original error:", error);
    }
  }
}

interface SavedPhoto {
  path: string;
  mediaType: string;
}

/** Tells the agent where the photos stay, so it can hand them to tools in this or a later turn. */
function photoNote(saved: readonly SavedPhoto[]): string {
  if (saved.length === 0) {
    return "";
  }

  const label = saved.length === 1 ? "Photo" : `${saved.length} photos`;
  return [
    `[${label} saved on the server, still usable by tools and in later messages:`,
    ...saved.map(({ path }) => path),
    "]",
  ].join("\n");
}

interface PendingAudio {
  kind: Extract<StoredMessageKind, "voice" | "audio" | "video_note">;
  fileId: string;
  size?: number;
  duration?: number;
  mediaType?: string;
  /** Noun used in replies to the user, e.g. "voice message". */
  label: string;
  article: string;
  /** Prefix shown to the agent before the transcript. */
  description: string;
}

function audioOf(message: TelegramMessage): PendingAudio | undefined {
  if (message.voice) {
    return {
      kind: "voice",
      fileId: message.voice.file_id,
      size: message.voice.file_size,
      duration: message.voice.duration,
      mediaType: message.voice.mime_type ?? "audio/ogg",
      label: "voice message",
      article: "voice messages",
      description: "Voice message",
    };
  }
  if (message.audio) {
    const title = message.audio.title ?? message.audio.file_name;
    return {
      kind: "audio",
      fileId: message.audio.file_id,
      size: message.audio.file_size,
      duration: message.audio.duration,
      mediaType: message.audio.mime_type,
      label: "audio file",
      article: "audio files",
      description: title ? `Audio file "${title}"` : "Audio file",
    };
  }
  if (message.video_note) {
    return {
      kind: "video_note",
      fileId: message.video_note.file_id,
      size: message.video_note.file_size,
      duration: message.video_note.duration,
      mediaType: "video/mp4",
      label: "video message",
      article: "video messages",
      description: "Video message audio",
    };
  }
  return undefined;
}

function mediaLabel(message: TelegramMessage): string | undefined {
  if (message.voice) return "voice message";
  if (message.audio) return "audio file";
  if (message.video_note) return "video message";
  if (message.photo?.length) return "photo";
  if (message.document) return "document";
  return undefined;
}

const AUDIO_EXTENSIONS: Readonly<Record<string, string>> = {
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/webm": "webm",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "video/mp4": "mp4",
};
const TRANSCRIBABLE_EXTENSIONS = new Set(["flac", "m4a", "mp3", "mp4", "mpeg", "mpga", "ogg", "wav", "webm"]);

/** OpenAI picks the decoder from the file name, and Telegram voice notes arrive as .oga, which it rejects. */
function audioFileName(kind: string, mediaType: string, filePath: string): string {
  const fromPath = filePath.split(".").at(-1)?.toLowerCase();
  const normalized = fromPath === "oga" || fromPath === "opus" ? "ogg" : fromPath;
  const extension =
    AUDIO_EXTENSIONS[mediaType] ??
    (normalized && TRANSCRIBABLE_EXTENSIONS.has(normalized) ? normalized : "ogg");
  return `${kind}.${extension}`;
}

function truncate(text: string): string {
  const codePoints = [...text];
  return codePoints.length > REPLY_CONTEXT_LIMIT
    ? `${codePoints.slice(0, REPLY_CONTEXT_LIMIT).join("")}…`
    : text;
}

function formatDate(seconds: number): string {
  return `${new Date(seconds * 1_000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function megabytes(bytes: number): string {
  return (bytes / 1_024 / 1_024).toFixed(1).replace(/\.0$/, "");
}

function minutes(seconds: number): string {
  const whole = Math.ceil(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")} min`;
}

function createSessionId(chatId: string): string {
  return `telegram-${chatId}-${randomUUID()}`;
}

function requireOption(value: string, name: string): string {
  const normalized = value.trim();
  if (normalized) {
    return normalized;
  }
  throw new Error(`TelegramAdapter requires a non-empty ${name}`);
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isFinite(value)
    ? fallback
    : Math.max(1, Math.trunc(value));
}

function extensionFor(mediaType: string): string {
  if (mediaType === "image/png") return ".png";
  if (mediaType === "image/webp") return ".webp";
  if (mediaType === "image/gif") return ".gif";
  return ".jpg";
}

function parseUserIdMap(
  value: TelegramAdapterOptions["userIdMap"],
): ReadonlyMap<string, string> {
  if (!value) {
    return new Map();
  }

  if (typeof value !== "string") {
    return new Map(
      Object.entries(value).map(([source, target]) =>
        mappingEntry(source, target),
      ),
    );
  }

  const normalized = value.trim();
  if (!normalized) {
    return new Map();
  }

  if (normalized.startsWith("{")) {
    const parsed: unknown = JSON.parse(normalized);
    if (!isStringRecord(parsed)) {
      throw new Error(
        "TelegramAdapter userIdMap JSON must contain string values",
      );
    }
    return parseUserIdMap(parsed);
  }

  return new Map(
    normalized.split(",").map((entry) => {
      const separator = entry.indexOf(":");
      if (separator < 1) {
        throw new Error(`Invalid Telegram userIdMap entry: ${entry}`);
      }
      return mappingEntry(
        entry.slice(0, separator),
        entry.slice(separator + 1),
      );
    }),
  );
}

function mappingEntry(source: string, target: string): [string, string] {
  const normalizedSource = requireOption(source, "userIdMap source");
  const normalizedTarget = requireOption(target, "userIdMap target");
  return [normalizedSource, normalizedTarget];
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every((item) => typeof item === "string");
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.trunc(number))) : fallback;
}
