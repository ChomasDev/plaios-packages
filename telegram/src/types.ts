import type { Database } from "@plaios/core/domain";

export interface TelegramAdapterOptions {
  botToken: string;
  chatId: string;
  fetch?: typeof globalThis.fetch;
  pollTimeoutSeconds?: number;
  /** Group consecutive messages from one sender until a pause. Zero disables grouping. */
  inputDebounceMs?: number;
  /** Max natural message bubbles per reply, before mandatory Telegram size splits. */
  maxReplyBubbles?: number;
  /** Minimum interval between sends to this chat. */
  bubbleDelayMs?: number;
  /** Only the first bubble rings by default. */
  silentFollowups?: boolean;
  maxImageBytes?: number;
  /** Where received photos are kept so later turns and tools can still use them. */
  photoDirectory?: string;
  /** Photos older than this are deleted when the adapter starts. */
  photoRetentionDays?: number;
  /** Maps Telegram sender IDs to stable application user IDs. */
  userIdMap?: Readonly<Record<string, string>> | string;
  /** Scoped database injected by the runtime; keeps sent messages and transcripts for reply context. */
  database?: Database;
  /** OpenAI API key for voice and audio transcription; without it voice messages are refused politely. */
  openaiApiKey?: string;
  transcriptionModel?: string;
  /** ISO-639-1 code, or "auto" to let the model detect the language. */
  transcriptionLanguage?: string;
  maxAudioBytes?: number;
  maxAudioSeconds?: number;
  transcriptionTimeoutSeconds?: number;
  onError?: (error: unknown) => void | Promise<void>;
}

export interface TelegramFile {
  file_id: string;
  file_unique_id?: string;
  file_size?: number;
}

export interface TelegramPhotoSize extends TelegramFile {
  width?: number;
  height?: number;
}

export interface TelegramVoice extends TelegramFile {
  duration?: number;
  mime_type?: string;
}

export interface TelegramAudio extends TelegramVoice {
  file_name?: string;
  title?: string;
  performer?: string;
}

export interface TelegramVideoNote extends TelegramFile {
  duration?: number;
  length?: number;
}

export interface TelegramUser {
  id: number | string;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  is_topic_message?: boolean;
  forward_origin?: unknown;
  date: number;
  text?: string;
  caption?: string;
  /** Shared by the photos of one album, which Telegram delivers as separate messages. */
  media_group_id?: string;
  photo?: TelegramPhotoSize[];
  voice?: TelegramVoice;
  audio?: TelegramAudio;
  video_note?: TelegramVideoNote;
  document?: TelegramFile & { file_name?: string };
  chat: { id: number | string };
  from?: TelegramUser;
  reply_to_message?: TelegramMessage;
  /** The part of the replied-to message the user selected, when they quoted only an excerpt. */
  quote?: { text: string; is_manual?: boolean };
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

export interface TelegramApiResponse<T = unknown> {
  ok?: boolean;
  error_code?: number;
  parameters?: { retry_after?: number };
  description?: string;
  result?: T;
}
