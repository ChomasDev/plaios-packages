import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  InputInterface,
  InputListener,
  InputMessage,
  OutputContent,
  OutputInterface,
} from "@plaios/core/domain";

import { TelegramMessageStore } from "./message-store.js";
import type { StoredMessageKind } from "./message-store.js";
import { TelegramApi } from "./telegram-api.js";
import { OpenAiTranscriber } from "./transcriber.js";
import type {
  TelegramAdapterOptions,
  TelegramMessage,
  TelegramUpdate,
} from "./types.js";

const MAX_MESSAGE_LENGTH = 4_096;
const DEFAULT_MAX_IMAGE_BYTES = 10 * 1_024 * 1_024;
const TYPING_INTERVAL_MS = 4_000;
// The Bot API refuses getFile for anything larger, so this is also the ceiling for maxAudioBytes.
const MAX_BOT_DOWNLOAD_BYTES = 20 * 1_024 * 1_024;
const DEFAULT_MAX_AUDIO_SECONDS = 600;
const DEFAULT_TRANSCRIPTION_TIMEOUT_SECONDS = 60;
const REPLY_CONTEXT_LIMIT = 1_500;

/** Telegram long-polling input and correlated output adapter. */
export class TelegramAdapter implements InputInterface, OutputInterface {
  readonly channel = "telegram" as const;
  readonly instructions = "Telegram shows plain text only: no markdown, no tables, no code fences. Use short paragraphs and lines starting with a dash for lists.";
  readonly description =
    "The Telegram chat that originated this message or the configured chat";

  private readonly api: TelegramApi;
  private readonly chatId: string;
  private readonly contexts = new AsyncLocalStorage<string>();
  private readonly sessions = new Map<string, string>();
  private readonly pollTimeoutSeconds: number;
  private readonly maxImageBytes: number;
  private readonly userIdMap: ReadonlyMap<string, string>;
  private readonly store: TelegramMessageStore;
  private readonly transcriber?: OpenAiTranscriber;
  private readonly maxAudioBytes: number;
  private readonly maxAudioSeconds: number;
  private readonly onError?: TelegramAdapterOptions["onError"];
  private abort?: AbortController;
  private listening = false;
  private offset = 0;

  constructor(options: TelegramAdapterOptions) {
    const botToken = requireOption(options.botToken, "botToken");
    this.chatId = requireOption(options.chatId, "chatId");
    const fetch = options.fetch ?? globalThis.fetch;
    this.api = new TelegramApi(botToken, fetch);
    this.pollTimeoutSeconds = Math.max(0, options.pollTimeoutSeconds ?? 25);
    this.maxImageBytes = positiveInteger(
      options.maxImageBytes,
      DEFAULT_MAX_IMAGE_BYTES,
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
    if (this.listening) {
      throw new Error("Telegram listener is already running");
    }

    this.listening = true;
    this.abort = new AbortController();

    try {
      while (this.listening) {
        await this.poll(listener);
      }
    } finally {
      this.listening = false;
      this.abort = undefined;
    }
  }

  async stop(): Promise<void> {
    this.listening = false;
    this.abort?.abort();
  }

  async write(content: OutputContent): Promise<void> {
    const text =
      typeof content === "string" ? content : await collectStream(content);
    if (text.length === 0) {
      return;
    }

    const chatId = this.contexts.getStore() ?? this.chatId;
    const sessionId = this.sessions.get(chatId);
    for (const chunk of splitMessage(text)) {
      const sent = await this.api.sendMessage(chatId, chunk);
      if (sent?.message_id !== undefined) {
        await this.remember({
          chatId,
          messageId: sent.message_id,
          role: "assistant",
          kind: "text",
          text: chunk,
          sessionId,
          createdAt: sent.date ? new Date(sent.date * 1_000) : new Date(),
        });
      }
    }
  }

  private async poll(listener: InputListener): Promise<void> {
    try {
      const updates = await this.api.getUpdates(
        this.offset,
        this.pollTimeoutSeconds,
        this.abort?.signal,
      );

      for (const update of updates) {
        await this.handleUpdate(update, listener);
      }
    } catch (error) {
      if (!this.listening || this.abort?.signal.aborted) {
        return;
      }

      await this.reportError(error);
      await delay(1_000);
    }
  }

  private async handleUpdate(
    update: TelegramUpdate,
    listener: InputListener,
  ): Promise<void> {
    this.offset = Math.max(this.offset, update.update_id + 1);
    const message = update.message;
    if (!message) {
      return;
    }

    const chatId = String(message.chat.id);
    if (chatId !== this.chatId) {
      return;
    }

    const typed = message.text?.trim();
    const caption = message.caption?.trim();
    const photo = message.photo?.at(-1);
    const audio = audioOf(message);

    if (!typed && !caption && !photo && !audio) {
      return;
    }

    if ((typed || caption) === "/new") {
      this.sessions.set(chatId, createSessionId(chatId));
      await this.api.sendMessage(chatId, "Started a new conversation.");
      return;
    }

    const sessionId = this.session(chatId);
    const createdAt = new Date(message.date * 1_000);
    let transcript: string | undefined;
    if (audio) {
      transcript = await this.transcribe(chatId, audio);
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
        createdAt,
      });
    }

    const body =
      audio && transcript !== undefined
        ? [`[${audio.description}, transcribed]`, transcript, caption ? `Caption: ${caption}` : ""]
            .filter(Boolean)
            .join("\n")
        : typed || caption || "Describe this image.";
    const reply = await this.replyContext(chatId, message);
    const text = reply ? `${reply.text}\n\n${body}` : body;

    const telegramUserId = message.from
      ? String(message.from.id)
      : undefined;
    let imageDirectory: string | undefined;
    let imagePath: string | undefined;
    let imageMediaType: string | undefined;

    if (photo) {
      try {
        const downloaded = await this.api.downloadFile(
          photo.file_id,
          this.maxImageBytes,
        );
        imageDirectory = await mkdtemp(join(tmpdir(), "agent-os-telegram-"));
        imageMediaType = downloaded.mediaType;
        imagePath = join(
          imageDirectory,
          `image${extensionFor(imageMediaType)}`,
        );
        await writeFile(imagePath, downloaded.bytes, { mode: 0o600 });
      } catch (error) {
        await this.reportError(error);
        await this.api.sendMessage(
          chatId,
          "I could not download that image safely. Please try a smaller JPEG or PNG.",
        );
        if (imageDirectory) {
          await rm(imageDirectory, { recursive: true, force: true });
        }
        return;
      }
    }

    const input: InputMessage = {
      id: `telegram-${message.message_id}`,
      channel: this.channel,
      sessionId,
      userId: telegramUserId
        ? this.userIdMap.get(telegramUserId) ?? telegramUserId
        : undefined,
      text,
      attachments: imagePath
        ? [{ type: "image", path: imagePath, mediaType: imageMediaType }]
        : undefined,
      createdAt,
      metadata: {
        preferredOutputChannel: this.channel,
        chatId,
        messageId: message.message_id,
        telegramUserId,
        hasPhoto: Boolean(photo),
        telegramPhotoFileId: photo?.file_id,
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
      await this.withTyping(chatId, () =>
        this.contexts.run(chatId, () => listener(input)),
      );
    } catch (error) {
      // Without this the user only sees silence, e.g. when the model login has expired.
      await this.reportError(error);
      const reason = error instanceof Error ? error.message : String(error);
      await this.notify(chatId, `Sorry, I could not answer that: ${reason.slice(0, 500)}`);
    } finally {
      if (imageDirectory) {
        await rm(imageDirectory, { recursive: true, force: true });
      }
    }
  }

  /** Returns the transcript, or undefined after telling the user why the audio could not be used. */
  private async transcribe(
    chatId: string,
    audio: PendingAudio,
  ): Promise<string | undefined> {
    const transcriber = this.transcriber;
    if (!transcriber) {
      await this.notify(
        chatId,
        `I cannot listen to ${audio.article} yet: transcription is not configured (set OPENAI_API_KEY). Please send it as text.`,
      );
      return undefined;
    }
    if (audio.size !== undefined && audio.size > this.maxAudioBytes) {
      await this.notify(
        chatId,
        `That ${audio.label} is too large to transcribe (${megabytes(audio.size)} MB, limit ${megabytes(this.maxAudioBytes)} MB).`,
      );
      return undefined;
    }
    if (audio.duration !== undefined && audio.duration > this.maxAudioSeconds) {
      await this.notify(
        chatId,
        `That ${audio.label} is too long to transcribe (${minutes(audio.duration)}, limit ${minutes(this.maxAudioSeconds)}).`,
      );
      return undefined;
    }

    try {
      const transcript = await this.withTyping(chatId, async () => {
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
        await this.notify(chatId, `I could not hear any words in that ${audio.label}.`);
        return undefined;
      }
      return transcript;
    } catch (error) {
      await this.reportError(error);
      const reason = error instanceof Error ? error.message : String(error);
      await this.notify(
        chatId,
        `I could not transcribe that ${audio.label}: ${reason.slice(0, 300)}. Please try again or send it as text.`,
      );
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
        lines.push(media ? `Transcript: ${truncate(stored.text)}` : truncate(stored.text));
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

  private async notify(chatId: string, text: string): Promise<void> {
    await this.api
      .sendMessage(chatId, text)
      .catch((sendError: unknown) => this.reportError(sendError));
  }

  private async withTyping<T>(chatId: string, work: () => T | Promise<T>): Promise<T> {
    let active = true;
    let inFlight = false;
    const abort = new AbortController();
    const sendTyping = async (): Promise<void> => {
      if (!active || inFlight) return;
      inFlight = true;
      try {
        await this.api.sendTyping(chatId, abort.signal);
      } catch (error) {
        if (active) await this.reportError(error);
      } finally {
        inFlight = false;
      }
    };

    void sendTyping();
    const timer = setInterval(() => void sendTyping(), TYPING_INTERVAL_MS);
    try {
      return await work();
    } finally {
      active = false;
      clearInterval(timer);
      abort.abort();
    }
  }

  private session(chatId: string): string {
    const current = this.sessions.get(chatId) ?? createSessionId(chatId);
    this.sessions.set(chatId, current);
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

async function collectStream(content: AsyncIterable<string>): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of content) {
    chunks.push(chunk);
  }
  return chunks.join("");
}

function splitMessage(text: string): string[] {
  const codePoints = [...text];
  const chunks: string[] = [];

  for (
    let offset = 0;
    offset < codePoints.length;
    offset += MAX_MESSAGE_LENGTH
  ) {
    chunks.push(
      codePoints.slice(offset, offset + MAX_MESSAGE_LENGTH).join(""),
    );
  }

  return chunks;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
