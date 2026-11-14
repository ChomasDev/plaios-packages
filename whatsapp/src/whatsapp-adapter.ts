import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityManifest,
  CapabilityResult,
  InputInterface,
  InputListener,
  InputMessage,
  OutputContent,
  OutputInterface,
} from "@plaios/core/domain";
import QRCode from "qrcode";

import { BaileysTransport } from "./baileys-transport.js";
import { phoneDigits, phoneJid, phoneList } from "./phone.js";
import type {
  ConnectionState,
  GuestMode,
  IncomingWhatsappMessage,
  WhatsappAdapterOptions,
  WhatsappTransport,
} from "./types.js";

const MAX_MESSAGE_LENGTH = 4_000;
const TYPING_INTERVAL_MS = 8_000;
const RECENT_LIMIT = 30;
const HOUR_MS = 60 * 60 * 1_000;

export const DEFAULT_GUEST_INSTRUCTIONS =
  "Rispondi per conto del proprietario di questo numero, che ora non è disponibile. Saluta, chiedi con garbo chi è e di cosa ha bisogno, e di' che il proprietario leggerà il messaggio e risponderà appena possibile. Rispondi nella lingua di chi scrive, in poche frasi.";

export interface WhatsappSendInput {
  to: string;
  text: string;
}

export interface WhatsappSendOutput {
  to: string;
  summary: string;
}

type Handling = "agent" | "guest" | "ignored" | "rate-limited";

interface RecentMessage {
  at: string;
  from: string;
  name?: string;
  handling: Handling;
  preview: string;
}

const manifest: CapabilityManifest = {
  id: "whatsapp.send",
  version: "1.0.0",
  name: "send_whatsapp_message",
  description:
    "Send a WhatsApp message from the PLAIOS WhatsApp number to any phone number. Use it when the owner asks to write, text or message someone on WhatsApp, or to notify themselves there. Replies from that person arrive as WhatsApp guest messages.",
  inputSchema: {
    type: "object",
    properties: {
      to: {
        type: "string",
        description: "Phone number with country code, e.g. +393331234567. The word \"owner\" sends it to the owner.",
      },
      text: { type: "string", description: "The exact message to send, plain text." },
    },
    required: ["to", "text"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: { to: { type: "string" }, summary: { type: "string" } },
    required: ["to", "summary"],
    additionalProperties: false,
  },
  tags: ["whatsapp", "message", "messaggio", "scrivi", "invia", "manda", "text", "sms", "chat"],
  examples: [
    { request: "scrivi su whatsapp a +39 333 1234567 che arrivo alle 9", arguments: { to: "+393331234567", text: "Arrivo alle 9" } },
  ],
};

/**
 * One WhatsApp linked device: input, output and the send capability share this instance.
 * The owner's number gets the full agent; everyone else gets a guest turn the host keeps closed.
 */
export class WhatsappAdapter implements InputInterface, OutputInterface, Capability<WhatsappSendInput, WhatsappSendOutput> {
  readonly channel = "whatsapp" as const;
  readonly manifest = manifest;
  readonly description = "The WhatsApp chat that sent this message, or the owner's WhatsApp";
  readonly instructions =
    "WhatsApp message: short, plain text. *bold* and _italic_ work, markdown headings, tables and links in brackets do not. Use short paragraphs and lines starting with a dash for lists.";

  private readonly ownerDigits: string;
  private readonly ownerUserId: string;
  private readonly guestMode: GuestMode;
  private readonly guestNumbers: Set<string>;
  private readonly guestInstructions: string;
  private readonly guestCapabilities: readonly string[];
  private readonly guestLimit: number;
  private readonly notifyOwner: boolean;
  private readonly authDirectory: string;
  private readonly transport: WhatsappTransport;
  private readonly onError?: WhatsappAdapterOptions["onError"];

  private readonly replyTo = new AsyncLocalStorage<string>();
  private readonly sessions = new Map<string, string>();
  private readonly guestTimes = new Map<string, number[]>();
  private readonly contacted = new Set<string>();
  private readonly recent: RecentMessage[] = [];
  private listener?: InputListener;
  private listening = false;
  private stopped?: () => void;
  private connected?: Promise<void>;
  private state: ConnectionState = "idle";
  private qr?: string;
  private me?: string;
  private lastError?: string;

  constructor(options: WhatsappAdapterOptions) {
    const owner = phoneDigits(options.ownerNumber);
    if (!owner) throw new Error("WhatsApp needs ownerNumber: your own number with country code, e.g. +393331234567");
    this.ownerDigits = owner;
    this.ownerUserId = options.ownerUserId?.trim() || `whatsapp:+${owner}`;
    this.guestMode = guestModeOf(options.guests);
    this.guestNumbers = phoneList(options.guestNumbers);
    this.guestInstructions = options.guestInstructions?.trim() || DEFAULT_GUEST_INSTRUCTIONS;
    this.guestCapabilities = (options.guestCapabilities ?? "").split(",").map((id) => id.trim()).filter(Boolean);
    this.guestLimit = positive(options.guestMessagesPerHour, 20);
    this.notifyOwner = options.notifyOwner === undefined ? true : options.notifyOwner === true || options.notifyOwner === "true";
    this.authDirectory = resolve(options.authDirectory?.trim() || ".agent-os/whatsapp");
    this.transport = options.transport ?? new BaileysTransport(join(this.authDirectory, "session"));
    this.onError = options.onError;
  }

  // ── Input ────────────────────────────────────────────────────────────────

  async start(listener: InputListener): Promise<void> {
    if (this.listening) throw new Error("WhatsApp listener is already running");
    this.listening = true;
    this.listener = listener;
    const stopped = new Promise<void>((resolve) => { this.stopped = resolve; });
    try {
      await this.loadContacted();
      await this.ensureConnected();
      await stopped;
    } finally {
      this.listening = false;
    }
  }

  async stop(): Promise<void> {
    this.listening = false;
    this.listener = undefined;
    this.connected = undefined;
    this.state = "idle";
    await this.transport.close();
    this.stopped?.();
  }

  /** Exposed for tests; the transport calls it for every new message. */
  async receive(message: IncomingWhatsappMessage): Promise<void> {
    if (message.fromMe || message.isGroup || !message.text) return;
    const listener = this.listener;
    if (!listener) return;

    const phone = message.senderPhone;
    const isOwner = phone === this.ownerDigits;
    const from = phone ? `+${phone}` : message.chatJid;

    if (!isOwner) {
      if (this.overLimit(message.chatJid)) {
        this.record(message, from, "rate-limited");
        return;
      }
      if (this.notifyOwner) {
        const who = message.senderName ? `${message.senderName} (${from})` : from;
        await this.safely(() => this.sendText(phoneJid(this.ownerDigits), `💬 ${who}:\n${message.text}`));
      }
      if (!this.mayAnswerGuest(phone)) {
        this.record(message, from, "ignored");
        return;
      }
    }

    this.record(message, from, isOwner ? "agent" : "guest");
    await this.safely(() => this.transport.markRead?.(message) ?? Promise.resolve());

    if (message.text === "/new") {
      this.sessions.set(message.chatJid, newSession(message.chatJid));
      await this.safely(() => this.sendText(message.chatJid, "Nuova conversazione."));
      return;
    }

    const input: InputMessage = {
      id: `whatsapp-${message.id}`,
      channel: this.channel,
      sessionId: this.session(message.chatJid),
      userId: isOwner ? this.ownerUserId : `whatsapp:${from}`,
      text: message.text,
      createdAt: message.timestamp,
      metadata: {
        preferredOutputChannel: this.channel,
        chatJid: message.chatJid,
        whatsappFrom: from,
        whatsappName: message.senderName,
      },
      ...(isOwner ? {} : { guest: { instructions: this.guestInstructions, capabilityIds: this.guestCapabilities } }),
    };

    try {
      await this.withTyping(message.chatJid, () => this.replyTo.run(message.chatJid, () => listener(input)));
    } catch (error) {
      await this.reportError(error);
      // A guest never sees internal errors: they could name the owner's tools or setup.
      const reason = error instanceof Error ? error.message : String(error);
      const text = isOwner ? `Non sono riuscito a rispondere: ${reason.slice(0, 500)}` : "Al momento non riesco a rispondere, riprova più tardi.";
      await this.safely(() => this.sendText(message.chatJid, text));
    }
  }

  // ── Output ───────────────────────────────────────────────────────────────

  async write(content: OutputContent): Promise<void> {
    const text = typeof content === "string" ? content : await collect(content);
    if (!text.trim()) return;
    await this.ensureConnected();
    await this.sendText(this.replyTo.getStore() ?? phoneJid(this.ownerDigits), text);
  }

  // ── Capability ───────────────────────────────────────────────────────────

  uiComponents() {
    return [];
  }

  docs(): string {
    return [
      "# send_whatsapp_message",
      "Sends a plain-text WhatsApp message from the PLAIOS WhatsApp number (a linked device, not the owner's own phone).",
      "- `to`: phone number with country code (`+39 333 1234567`, `0039...` and spaces are fine), or `owner` for the owner's own chat.",
      "- `text`: the exact message. Write it as the owner would want it sent; it is not edited.",
      "Replying to the current WhatsApp chat needs no tool: the answer goes there by itself.",
      `People you message ${this.guestMode === "off" ? "do not get answers from the agent (guests are off), but their replies are forwarded to the owner" : "may reply; the agent answers them as guests, with no access to the owner's data"}.`,
      "Never available in guest conversations.",
    ].join("\n");
  }

  async execute(input: WhatsappSendInput, context: CapabilityExecutionContext): Promise<CapabilityResult<WhatsappSendOutput>> {
    if (context.metadata?.guest === true) {
      return { success: false, error: { code: "forbidden", message: "Sending WhatsApp messages is only available to the owner." } };
    }
    const to = /^\s*owner\s*$/i.test(input.to) ? this.ownerDigits : phoneDigits(input.to);
    if (!to) {
      return { success: false, error: { code: "invalid_number", message: `"${input.to}" is not a phone number with country code, e.g. +393331234567.` } };
    }
    if (!input.text?.trim()) {
      return { success: false, error: { code: "empty_text", message: "The message is empty." } };
    }
    try {
      await this.ensureConnected();
      if (this.state !== "open") {
        return { success: false, error: { code: "not_linked", message: "WhatsApp is not linked yet: scan the QR code on the WhatsApp page in PLAIOS.", retryable: true } };
      }
      await this.sendText(phoneJid(to), input.text.trim());
      if (to !== this.ownerDigits) await this.rememberContacted(to);
      return { success: true, data: { to: `+${to}`, summary: `Messaggio WhatsApp inviato a +${to}.` } };
    } catch (error) {
      return { success: false, error: { code: "send_failed", message: error instanceof Error ? error.message : String(error), retryable: true } };
    }
  }

  // ── Page ─────────────────────────────────────────────────────────────────

  async microfrontendData() {
    return {
      ...(await this.status()),
      actions: {
        status: () => this.status(),
        pairingCode: (phone: string) => this.pairingCode(phone),
        logout: () => this.logout(),
      },
    };
  }

  private async status() {
    return {
      state: this.state,
      me: this.me ? `+${this.me}` : undefined,
      qr: this.state === "qr" && this.qr ? await QRCode.toDataURL(this.qr, { margin: 1, width: 280 }) : undefined,
      lastError: this.lastError,
      owner: `+${this.ownerDigits}`,
      guests: this.guestMode,
      guestNumbers: [...this.guestNumbers].map((digits) => `+${digits}`),
      contacted: [...this.contacted].map((digits) => `+${digits}`),
      notifyOwner: this.notifyOwner,
      recent: [...this.recent].reverse(),
    };
  }

  private async pairingCode(phone: string): Promise<{ code?: string; error?: string }> {
    const digits = phoneDigits(phone);
    if (!digits) return { error: "Scrivi il numero da collegare con il prefisso, es. +393331234567." };
    if (!this.transport.requestPairingCode) return { error: "Questo collegamento supporta solo il QR." };
    try {
      await this.ensureConnected();
      return { code: await this.transport.requestPairingCode(digits) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async logout(): Promise<{ ok: boolean }> {
    await this.transport.logout?.();
    return { ok: true };
  }

  // ── Internals ────────────────────────────────────────────────────────────

  private ensureConnected(): Promise<void> {
    this.connected ??= this.transport.connect({
      onMessage: (message) => this.receive(message),
      onState: (state, detail) => {
        this.state = state;
        if (detail?.qr) this.qr = detail.qr;
        if (detail?.me) this.me = detail.me;
        if (state === "open") this.lastError = undefined;
        if (detail?.error) this.lastError = detail.error;
      },
    }).catch((error: unknown) => {
      this.connected = undefined;
      throw error;
    });
    return this.connected;
  }

  private mayAnswerGuest(phone: string | undefined): boolean {
    if (this.guestMode === "everyone") return true;
    if (this.guestMode === "allowlist") return Boolean(phone && (this.guestNumbers.has(phone) || this.contacted.has(phone)));
    return false;
  }

  private overLimit(chatJid: string): boolean {
    const now = Date.now();
    const times = (this.guestTimes.get(chatJid) ?? []).filter((time) => now - time < HOUR_MS);
    times.push(now);
    this.guestTimes.set(chatJid, times);
    return times.length > this.guestLimit;
  }

  private async sendText(jid: string, text: string): Promise<void> {
    for (const chunk of split(text)) await this.transport.sendText(jid, chunk);
  }

  private async withTyping(jid: string, work: () => void | Promise<void>): Promise<void> {
    const typing = () => void this.transport.setTyping(jid, true).catch(() => undefined);
    typing();
    const timer = setInterval(typing, TYPING_INTERVAL_MS);
    try {
      await work();
    } finally {
      clearInterval(timer);
      void this.transport.setTyping(jid, false).catch(() => undefined);
    }
  }

  private session(chatJid: string): string {
    const current = this.sessions.get(chatJid) ?? newSession(chatJid);
    this.sessions.set(chatJid, current);
    return current;
  }

  private record(message: IncomingWhatsappMessage, from: string, handling: Handling): void {
    this.recent.push({ at: message.timestamp.toISOString(), from, name: message.senderName, handling, preview: message.text.slice(0, 160) });
    if (this.recent.length > RECENT_LIMIT) this.recent.shift();
  }

  private async loadContacted(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(join(this.authDirectory, "contacted.json"), "utf8")) as unknown;
      if (Array.isArray(saved)) for (const entry of saved) if (typeof entry === "string") this.contacted.add(entry);
    } catch {
      // First run: nobody contacted yet.
    }
  }

  /** In allowlist mode, people the owner wrote to may reply and get guest answers. */
  private async rememberContacted(digits: string): Promise<void> {
    if (this.contacted.has(digits)) return;
    this.contacted.add(digits);
    await mkdir(this.authDirectory, { recursive: true, mode: 0o700 });
    await writeFile(join(this.authDirectory, "contacted.json"), JSON.stringify([...this.contacted]), { mode: 0o600 });
  }

  private async safely(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      await this.reportError(error);
    }
  }

  private async reportError(error: unknown): Promise<void> {
    this.lastError = error instanceof Error ? error.message : String(error);
    if (!this.onError) {
      console.error("[whatsapp]", error);
      return;
    }
    try {
      await this.onError(error);
    } catch (callbackError) {
      console.error("[whatsapp] Error reporter failed:", callbackError, "Original error:", error);
    }
  }
}

function guestModeOf(value: string | undefined): GuestMode {
  const mode = (value ?? "off").trim().toLowerCase();
  if (mode === "off" || mode === "allowlist" || mode === "everyone") return mode;
  throw new Error(`WhatsApp guests must be off, allowlist or everyone, not "${value}"`);
}

function positive(value: number | string | undefined, fallback: number): number {
  const number = typeof value === "string" ? Number(value) : value;
  return number === undefined || !Number.isFinite(number) ? fallback : Math.max(1, Math.trunc(number));
}

function newSession(chatJid: string): string {
  return `whatsapp-${chatJid.split("@")[0]}-${randomUUID()}`;
}

function split(text: string): string[] {
  const codePoints = [...text];
  const chunks: string[] = [];
  for (let offset = 0; offset < codePoints.length; offset += MAX_MESSAGE_LENGTH) {
    chunks.push(codePoints.slice(offset, offset + MAX_MESSAGE_LENGTH).join(""));
  }
  return chunks;
}

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let text = "";
  for await (const chunk of stream) text += chunk;
  return text;
}
