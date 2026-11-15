import { mkdir, rm } from "node:fs/promises";

import makeWASocket, {
  areJidsSameUser,
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
  type proto,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";

import {
  MediaTooLargeError,
  type DownloadedMedia,
  type IncomingWhatsappMessage,
  type QuotedWhatsappMessage,
  type WhatsappMedia,
  type WhatsappTransport,
  type WhatsappTransportHandlers,
} from "./types.js";

const RECONNECT_DELAY_MS = 3_000;

/** WhatsApp Web multi-device through Baileys, linked once by QR or pairing code. */
export class BaileysTransport implements WhatsappTransport {
  private socket?: WASocket;
  private handlers?: WhatsappTransportHandlers;
  private closed = false;
  private reconnect?: NodeJS.Timeout;

  constructor(private readonly authDirectory: string) {}

  async connect(handlers: WhatsappTransportHandlers): Promise<void> {
    this.handlers = handlers;
    this.closed = false;
    await this.open();
  }

  private async open(): Promise<void> {
    if (this.closed) return;
    this.handlers?.onState("connecting");
    await mkdir(this.authDirectory, { recursive: true, mode: 0o700 });
    const { state, saveCreds } = await useMultiFileAuthState(this.authDirectory);
    const socket = makeWASocket({
      auth: state,
      logger: silentLogger,
      browser: Browsers.macOS("Chrome"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    this.socket = socket;

    socket.ev.on("creds.update", saveCreds);
    socket.ev.on("connection.update", (update) => {
      if (socket !== this.socket) return;
      if (update.qr) this.handlers?.onState("qr", { qr: update.qr });
      if (update.connection === "open") {
        this.handlers?.onState("open", { me: socket.user?.id ? jidNormalizedUser(socket.user.id).split("@")[0] : undefined });
      }
      if (update.connection === "close") {
        const code = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          // The phone removed this device: forget the session so the next start shows a new QR.
          this.handlers?.onState("logged-out");
          void rm(this.authDirectory, { recursive: true, force: true }).then(() => this.scheduleReconnect());
          return;
        }
        this.handlers?.onState("closed", { error: update.lastDisconnect?.error?.message });
        this.scheduleReconnect();
      }
    });
    socket.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify") return;
      for (const message of messages) {
        const incoming = toIncoming(message, (jid) => this.isMe(jid));
        if (incoming) void this.handlers?.onMessage(incoming);
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    clearTimeout(this.reconnect);
    this.reconnect = setTimeout(() => void this.open().catch((error: unknown) => {
      this.handlers?.onState("closed", { error: error instanceof Error ? error.message : String(error) });
      this.scheduleReconnect();
    }), RECONNECT_DELAY_MS);
  }

  async sendText(jid: string, text: string): Promise<string | void> {
    const sent = await this.ready().sendMessage(jid, { text });
    return sent?.key.id ?? undefined;
  }

  async downloadMedia(message: IncomingWhatsappMessage, maxBytes: number): Promise<DownloadedMedia> {
    const raw = message.raw as WAMessage | undefined;
    if (!raw?.message) {
      throw new Error("the message has no media to download");
    }

    const socket = this.ready();
    const stream = await downloadMediaMessage(raw, "stream", {}, {
      logger: silentLogger as never,
      reuploadRequest: (expired) => socket.updateMediaMessage(expired),
    });

    // Counted while streaming, so an oversized file is never held in memory whole.
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > maxBytes) {
        stream.destroy();
        throw new MediaTooLargeError(maxBytes);
      }
      chunks.push(chunk);
    }

    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return { bytes, mediaType: message.media?.mediaType ?? "application/octet-stream" };
  }

  async setTyping(jid: string, typing: boolean): Promise<void> {
    await this.ready().sendPresenceUpdate(typing ? "composing" : "paused", jid);
  }

  async markRead(message: IncomingWhatsappMessage): Promise<void> {
    const raw = message.raw as WAMessage | undefined;
    if (raw?.key) await this.ready().readMessages([raw.key]);
  }

  async requestPairingCode(phoneDigits: string): Promise<string> {
    return this.ready().requestPairingCode(phoneDigits);
  }

  async logout(): Promise<void> {
    await this.socket?.logout();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.reconnect);
    const socket = this.socket;
    this.socket = undefined;
    socket?.ev.removeAllListeners(undefined as never);
    socket?.end(undefined);
  }

  private isMe(jid: string | undefined | null): boolean {
    const user = this.socket?.user;
    if (!jid || !user) return false;
    return areJidsSameUser(jid, user.id) || Boolean(user.lid && areJidsSameUser(jid, user.lid));
  }

  private ready(): WASocket {
    if (!this.socket) throw new Error("WhatsApp is not connected");
    return this.socket;
  }
}

function toIncoming(message: WAMessage, isMe: (jid: string | undefined | null) => boolean): IncomingWhatsappMessage | undefined {
  const chatJid = message.key.remoteJid;
  if (!chatJid || !message.message) return undefined;
  const content = normalizeMessageContent(message.message);
  const isGroup = chatJid.endsWith("@g.us");
  // Only a jid on the phone-number server proves the number; a LID alone does not.
  const candidates = isGroup
    ? [message.key.participant, message.key.participantAlt]
    : [chatJid, message.key.remoteJidAlt];
  const phone = candidates.find((jid) => jid?.endsWith("@s.whatsapp.net"));
  return {
    id: message.key.id ?? `${chatJid}-${Date.now()}`,
    chatJid,
    senderPhone: phone ? jidNormalizedUser(phone).split("@")[0] : undefined,
    senderName: message.pushName ?? undefined,
    text: textOf(content),
    timestamp: new Date(Number(message.messageTimestamp ?? Date.now() / 1_000) * 1_000),
    fromMe: Boolean(message.key.fromMe),
    isGroup: isGroup || chatJid.endsWith("@broadcast") || chatJid.endsWith("@newsletter"),
    media: mediaOf(content),
    quoted: quotedOf(content, isMe),
    raw: message,
  };
}

function textOf(content: proto.IMessage | undefined): string {
  return (
    content?.conversation ??
    content?.extendedTextMessage?.text ??
    content?.imageMessage?.caption ??
    content?.videoMessage?.caption ??
    content?.documentMessage?.caption ??
    ""
  ).trim();
}

/** Exported for tests. Only media the adapter can show to the model or transcribe. */
export function mediaOf(content: proto.IMessage | undefined | null): WhatsappMedia | undefined {
  if (!content) return undefined;

  if (content.imageMessage) {
    return media("image", content.imageMessage);
  }

  if (content.stickerMessage) {
    return media("sticker", content.stickerMessage);
  }

  if (content.audioMessage) {
    return media(content.audioMessage.ptt ? "voice" : "audio", content.audioMessage);
  }

  // GIFs are silent loops: nothing to transcribe.
  const video = content.ptvMessage ?? content.videoMessage;
  if (video && !video.gifPlayback) {
    return media("video", video);
  }

  const document = content.documentMessage;
  const documentType = bareType(document?.mimetype);
  if (document && documentType?.startsWith("image/")) {
    return media("image", document);
  }

  if (document && (documentType?.startsWith("audio/") || documentType?.startsWith("video/"))) {
    return media(documentType.startsWith("audio/") ? "audio" : "video", document);
  }

  return undefined;
}

function media(
  kind: WhatsappMedia["kind"],
  source: { mimetype?: string | null; fileLength?: number | { toNumber(): number } | null; seconds?: number | null; fileName?: string | null },
): WhatsappMedia {
  const size = source.fileLength == null ? undefined : Number(source.fileLength);
  return {
    kind,
    mediaType: bareType(source.mimetype),
    size: size !== undefined && Number.isFinite(size) && size > 0 ? size : undefined,
    seconds: source.seconds ?? undefined,
    fileName: source.fileName ?? undefined,
  };
}

/** Exported for tests. */
export function quotedOf(
  content: proto.IMessage | undefined | null,
  isMe: (jid: string | undefined | null) => boolean,
): QuotedWhatsappMessage | undefined {
  const context = contextInfoOf(content);
  const quotedMessage = context?.quotedMessage;
  if (!context || !quotedMessage) return undefined;

  const quoted = normalizeMessageContent(quotedMessage);
  const text = textOf(quoted);
  return {
    id: context.stanzaId ?? undefined,
    fromMe: isMe(context.participant),
    text: text || undefined,
    mediaLabel: mediaLabel(quoted),
  };
}

function contextInfoOf(content: proto.IMessage | undefined | null): proto.IContextInfo | undefined {
  if (!content) return undefined;
  const carrier =
    content.extendedTextMessage ??
    content.imageMessage ??
    content.videoMessage ??
    content.ptvMessage ??
    content.audioMessage ??
    content.stickerMessage ??
    content.documentMessage;
  return carrier?.contextInfo ?? undefined;
}

function mediaLabel(content: proto.IMessage | undefined): string | undefined {
  const kind = mediaOf(content)?.kind;
  if (kind === "voice") return "voice message";
  if (kind === "audio") return "audio file";
  if (kind === "video") return "video";
  if (kind === "sticker") return "sticker";
  if (kind === "image") return content?.documentMessage ? "image document" : "photo";
  if (content?.documentMessage) return "document";
  if (content?.videoMessage) return "GIF";
  if (content?.locationMessage) return "location";
  if (content?.contactMessage) return "contact";
  return undefined;
}

function bareType(mimetype: string | null | undefined): string | undefined {
  const type = mimetype?.split(";")[0]?.trim().toLowerCase();
  return type || undefined;
}

const silentLogger = {
  level: "silent",
  child() { return silentLogger; },
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
};
