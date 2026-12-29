import type { Database, EventBus } from "@plaios/core/domain";

export interface VideoOutputOptions {
  database: Database;
  ownerId?: string;
  events?: EventBus;
  host?: string;
  port?: number | string;
  publicUrl?: string;
  allowedMediaOrigins?: string | readonly string[];
  ttlSeconds?: number | string;
  ackTimeoutMs?: number | string;
}

export interface DisplayBinding {
  name: string;
  channel: string;
  device?: string;
  room?: string;
  shared: boolean;
}

export interface PairedDisplay extends DisplayBinding {
  id: string;
  pairedAt: string;
  lastSeenAt?: string;
  online: boolean;
}

export interface DisplaySnapshot {
  configured: boolean;
  running: boolean;
  receiverUrl: string;
  displays: readonly PairedDisplay[];
  pairingExpiresAt?: string;
}

export interface PairingCode {
  code: string;
  expiresAt: string;
}

export interface DisplayDashboard extends DisplaySnapshot {
  actions?: {
    refresh(): Promise<DisplaySnapshot>;
    issueCode(binding: DisplayBinding): Promise<PairingCode>;
    cancelCode(): Promise<DisplaySnapshot>;
    revoke(id: string): Promise<DisplaySnapshot>;
  };
}

export interface Delivery {
  delivered: boolean;
  reason?: string;
}
