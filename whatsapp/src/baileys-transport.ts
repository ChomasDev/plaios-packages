import { mkdir, rm } from "node:fs/promises";

import makeWASocket, {
  Browsers,
  DisconnectReason,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";

import type {
  IncomingWhatsappMessage,
  WhatsappTransport,
  WhatsappTransportHandlers,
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
        const incoming = toIncoming(message);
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

  async sendText(jid: string, text: string): Promise<void> {
    await this.ready().sendMessage(jid, { text });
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

  private ready(): WASocket {
    if (!this.socket) throw new Error("WhatsApp is not connected");
    return this.socket;
  }
}

function toIncoming(message: WAMessage): IncomingWhatsappMessage | undefined {
  const chatJid = message.key.remoteJid;
  if (!chatJid || !message.message) return undefined;
  const content = normalizeMessageContent(message.message);
  const text = (
    content?.conversation ??
    content?.extendedTextMessage?.text ??
    content?.imageMessage?.caption ??
    content?.videoMessage?.caption ??
    ""
  ).trim();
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
    text,
    timestamp: new Date(Number(message.messageTimestamp ?? Date.now() / 1_000) * 1_000),
    fromMe: Boolean(message.key.fromMe),
    isGroup: isGroup || chatJid.endsWith("@broadcast") || chatJid.endsWith("@newsletter"),
    raw: message,
  };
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
