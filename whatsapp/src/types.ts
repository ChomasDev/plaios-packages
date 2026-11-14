/** Who may get an answer from the agent besides the owner. */
export type GuestMode = "off" | "allowlist" | "everyone";

export interface WhatsappAdapterOptions {
  /** The owner's own number with country code, e.g. +393331234567. Only this number gets the full agent. */
  ownerNumber: string;
  /** Application user id for the owner, so WhatsApp shares the owner's long-term memory. */
  ownerUserId?: string;
  guests?: GuestMode | string;
  /** Comma-separated numbers allowed in `allowlist` mode. */
  guestNumbers?: string;
  /** What the agent says and does for guests. It never replaces the built-in guest guardrails. */
  guestInstructions?: string;
  /** Comma-separated capability ids a guest turn may use. Empty: none. */
  guestCapabilities?: string;
  guestMessagesPerHour?: number | string;
  /** Forward every message from someone else to the owner's chat. */
  notifyOwner?: boolean | string;
  /** Where the linked-device session is stored. */
  authDirectory?: string;
  /** Replaced in tests. */
  transport?: WhatsappTransport;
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
  text: string;
  timestamp: Date;
  fromMe: boolean;
  isGroup: boolean;
  /** Opaque handle the transport needs to mark the message as read. */
  raw?: unknown;
}

export interface WhatsappTransportHandlers {
  onMessage(message: IncomingWhatsappMessage): void | Promise<void>;
  onState(state: ConnectionState, detail?: { qr?: string; me?: string; error?: string }): void;
}

/** The WhatsApp connection; the default one is Baileys (WhatsApp Web multi-device). */
export interface WhatsappTransport {
  connect(handlers: WhatsappTransportHandlers): Promise<void>;
  sendText(jid: string, text: string): Promise<void>;
  setTyping(jid: string, typing: boolean): Promise<void>;
  markRead?(message: IncomingWhatsappMessage): Promise<void>;
  /** Links by code instead of QR: WhatsApp > Linked devices > Link with phone number. */
  requestPairingCode?(phoneDigits: string): Promise<string>;
  logout?(): Promise<void>;
  close(): Promise<void>;
}
