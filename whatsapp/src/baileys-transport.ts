import { mkdir, rm } from "node:fs/promises";

import makeWASocket, {
  areJidsSameUser,
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
  type BaileysEventMap,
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

interface BaileysDriver {
  useMultiFileAuthState: typeof useMultiFileAuthState;
  makeWASocket: typeof makeWASocket;
}

interface Connection {
  handlers: WhatsappTransportHandlers;
}

/** WhatsApp Web multi-device through Baileys, linked once by QR or pairing code. */
export class BaileysTransport implements WhatsappTransport {
  private socket?: WASocket;
  private connection?: Connection;
  private detach?: () => void;
  private pending = Promise.resolve();
  private reconnect?: NodeJS.Timeout;

  constructor(
    private readonly authDirectory: string,
    private readonly driver: BaileysDriver = { useMultiFileAuthState, makeWASocket },
  ) {}

  async connect(handlers: WhatsappTransportHandlers): Promise<void> {
    if (this.connection) throw new Error("WhatsApp is already connected or connecting");

    const connection = { handlers };
    this.connection = connection;
    try {
      await this.enqueue(() => this.open(connection));
    } catch (error) {
      if (this.connection === connection) this.connection = undefined;

      throw error;
    }
  }

  /** Credentials must finish saving before logout removes them or a new connection reads them. */
  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.pending.then(work);
    this.pending = next.catch(() => undefined);
    return next;
  }

  private async open(connection: Connection): Promise<void> {
    if (this.connection !== connection || this.socket) return;

    const { handlers } = connection;
    handlers.onState("connecting");
    await mkdir(this.authDirectory, { recursive: true, mode: 0o700 });
    if (this.connection !== connection) return;

    const { state, saveCreds } = await this.driver.useMultiFileAuthState(this.authDirectory);
    if (this.connection !== connection) return;

    const socket = this.driver.makeWASocket({
      auth: state,
      logger: silentLogger,
      browser: Browsers.macOS("Chrome"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    this.socket = socket;
    const active = () => this.connection === connection && this.socket === socket;
    const credentials = () => {
      if (!active()) return;

      void this.enqueue(saveCreds).catch(() => {
        if (!active()) return;

        this.releaseSocket();
        void this.enqueue(() => socket.end(undefined)).catch(() => undefined);
        handlers.onState("closed", { error: "Impossibile salvare la sessione WhatsApp." });
        this.scheduleReconnect(connection);
      });
    };
    const update = (event: BaileysEventMap["connection.update"]) => {
      if (!active()) return;

      if (event.qr) handlers.onState("qr", { qr: event.qr });
      if (event.connection === "open") {
        handlers.onState("open", { me: socket.user?.id ? jidNormalizedUser(socket.user.id).split("@")[0] : undefined });
      }
      if (event.connection !== "close" || !active()) return;

      const failure = event.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined;
      this.releaseSocket();
      if (failure?.output?.statusCode === DisconnectReason.loggedOut) {
        void this.enqueue(() => rm(this.authDirectory, { recursive: true, force: true })).then(
          () => this.scheduleReconnect(connection),
          () => {
            if (this.connection === connection) {
              handlers.onState("closed", { error: "Impossibile rimuovere la sessione WhatsApp." });
            }
          },
        );
        handlers.onState("logged-out");
        return;
      }

      handlers.onState("closed", { error: "Connessione WhatsApp interrotta." });
      this.scheduleReconnect(connection);
    };
    const receive = ({ messages, type }: BaileysEventMap["messages.upsert"]) => {
      if (type !== "notify" || !active()) return;

      for (const message of messages) {
        if (!active()) return;

        const incoming = toIncoming(message, (jid) => this.isMe(jid));
        if (incoming) void this.deliver(handlers, incoming);
      }
    };
    socket.ev.on("creds.update", credentials);
    socket.ev.on("connection.update", update);
    socket.ev.on("messages.upsert", receive);
    this.detach = () => {
      socket.ev.off("creds.update", credentials);
      socket.ev.off("connection.update", update);
      socket.ev.off("messages.upsert", receive);
    };
  }

  private async deliver(handlers: WhatsappTransportHandlers, message: IncomingWhatsappMessage): Promise<void> {
    try {
      await handlers.onMessage(message);
    } catch {
      console.error("[whatsapp] Could not process an incoming message");
    }
  }

  private releaseSocket(): void {
    this.socket = undefined;
    this.detach?.();
    this.detach = undefined;
  }

  private scheduleReconnect(connection: Connection): void {
    if (this.connection !== connection) return;

    clearTimeout(this.reconnect);
    this.reconnect = setTimeout(() => {
      void this.enqueue(() => this.open(connection)).catch(() => {
        if (this.connection !== connection) return;

        connection.handlers.onState("closed", { error: "Impossibile ricollegare WhatsApp." });
        this.scheduleReconnect(connection);
      });
    }, RECONNECT_DELAY_MS);
    this.reconnect.unref?.();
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
      if (socket !== this.socket) {
        stream.destroy();
        throw new Error("WhatsApp connection changed during download");
      }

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
    const socket = this.ready();
    const code = await socket.requestPairingCode(phoneDigits);
    if (socket !== this.socket) throw new Error("WhatsApp connection changed during pairing");

    return code;
  }

  async logout(): Promise<void> {
    await this.ready().logout();
  }

  async close(): Promise<void> {
    this.connection = undefined;
    clearTimeout(this.reconnect);
    this.reconnect = undefined;
    const socket = this.socket;
    this.releaseSocket();
    if (socket) await this.enqueue(() => socket.end(undefined));
    else await this.pending;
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
