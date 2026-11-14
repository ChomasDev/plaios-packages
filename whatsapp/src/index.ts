export {
  DEFAULT_GUEST_INSTRUCTIONS,
  WhatsappAdapter,
  WhatsappAdapter as WhatsappInput,
  WhatsappAdapter as WhatsappOutput,
  WhatsappAdapter as WhatsappCapability,
  type WhatsappSendInput,
  type WhatsappSendOutput,
} from "./whatsapp-adapter.js";
export { BaileysTransport } from "./baileys-transport.js";
export type {
  ConnectionState,
  GuestMode,
  IncomingWhatsappMessage,
  WhatsappAdapterOptions,
  WhatsappTransport,
  WhatsappTransportHandlers,
} from "./types.js";
