import type { CapabilityCatalog } from "@plaios/core/domain";

/** Who may get an answer from the agent besides the owner. */
export type GuestMode = "off" | "allowlist" | "everyone";

export interface WhatsappAdapterOptions {
  /** The owner's own number with country code, e.g. +393331234567. Only this number gets the full agent. */
  ownerNumber: string;
  /** Supplied by the host. A missing host identity never grants permission to send. */
  ownerId?: string;
  /** Legacy standalone alias, ignored whenever the host supplies the ownerId option. */
  ownerUserId?: string;
  capabilityDiscovery?: CapabilityCatalog;
  guests?: GuestMode | string;
  /** Comma-separated numbers allowed in `allowlist` mode. */
  guestNumbers?: string;
  /** What the agent says and does for guests. It never replaces the built-in guest guardrails. */
  guestInstructions?: string;
  /** Comma-separated read-only web search capability IDs to verify in the host catalog. */
  guestCapabilities?: string;
  guestMessagesPerHour?: number | string;
  /** Forward every message from someone else to the owner's chat. */
  notifyOwner?: boolean | string;
  /** Where the linked-device session is stored. */
  authDirectory?: string;
  /** Largest image (photo, sticker, image document) downloaded for the agent, in bytes. Default 10 MB. */
  maxImageBytes?: number | string;
  /** OpenAI API key for voice notes, audio and video; without it they are refused with a clear reply. */
  openaiApiKey?: string;
  /** Default gpt-4o-mini-transcribe. */
  transcriptionModel?: string;
  /** ISO-639-1 code, or "auto". Default it. */
  transcriptionLanguage?: string;
  /** Largest audio or video sent to transcription, in bytes. Default and ceiling 25 MB (the OpenAI upload limit). */
  maxAudioBytes?: number | string;
  /** Longest audio or video transcribed, in seconds. Default 600. */
  maxAudioSeconds?: number | string;
  transcriptionTimeoutSeconds?: number | string;
  /** Replaced in tests. */
  transport?: WhatsappTransport;
  /** Replaced in tests; used for transcription. */
  fetch?: typeof globalThis.fetch;
  onError?: (error: unknown) => void | Promise<void>;
}

export type ConnectionState = "idle" | "connecting" | "qr" | "open" | "logged-out" | "closed";

export interface IncomingWhatsappMessage {
  id: string;
  /** Chat to reply to, as WhatsApp addressed it (phone or LID jid). */
  chatJid: string;
  /** Sender's phone number in digits when WhatsApp disclosed it. Never guessed. */
  senderPhone?: string;
  senderName?: string;
  /** Typed text or the media caption; empty for media without one. */
  text: string;
  timestamp: Date;
  fromMe: boolean;
  isGroup: boolean;
  /** Image, audio or video the adapter may download with `downloadMedia`. */
  media?: WhatsappMedia;
  /** The message this one replies to. */
  quoted?: QuotedWhatsappMessage;
  /** Opaque handle the transport needs to mark the message as read or download its media. */
  raw?: unknown;
}

/** image covers photos and image documents; voice is a push-to-talk note; video covers video notes. */
export type WhatsappMediaKind = "image" | "sticker" | "voice" | "audio" | "video";

export interface WhatsappMedia {
  kind: WhatsappMediaKind;
  /** MIME type without parameters, e.g. audio/ogg. */
  mediaType?: string;
  /** Size WhatsApp announced, in bytes. */
  size?: number;
  seconds?: number;
  fileName?: string;
}

export interface QuotedWhatsappMessage {
  id?: string;
  /** True when the quoted message was sent by this linked number (the agent). */
  fromMe: boolean;
  /** Text or caption of the quoted message. */
  text?: string;
  /** What the quoted message carried, e.g. "voice message", "photo". */
  mediaLabel?: string;
}

export interface DownloadedMedia {
  bytes: Uint8Array<ArrayBuffer>;
  mediaType: string;
}

/** Thrown by `downloadMedia` when the file is larger than allowed. */
export class MediaTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`media is larger than ${limit} bytes`);
    this.name = "MediaTooLargeError";
  }
}

export interface WhatsappTransportHandlers {
  onMessage(message: IncomingWhatsappMessage): void | Promise<void>;
  onState(state: ConnectionState, detail?: { qr?: string; me?: string; error?: string }): void;
}

/** The WhatsApp connection; the default one is Baileys (WhatsApp Web multi-device). */
export interface WhatsappTransport {
  connect(handlers: WhatsappTransportHandlers): Promise<void>;
  /** Resolves to the sent message id when the transport knows it. */
  sendText(jid: string, text: string): Promise<string | void>;
  /** Downloads the media of an incoming message, failing with MediaTooLargeError past maxBytes. */
  downloadMedia?(message: IncomingWhatsappMessage, maxBytes: number): Promise<DownloadedMedia>;
  setTyping(jid: string, typing: boolean): Promise<void>;
  markRead?(message: IncomingWhatsappMessage): Promise<void>;
  /** Links by code instead of QR: WhatsApp > Linked devices > Link with phone number. */
  requestPairingCode?(phoneDigits: string): Promise<string>;
  logout?(): Promise<void>;
  close(): Promise<void>;
}
