import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { Database, DatabaseRecord, DatabaseStructure, DisplayOrigin } from "@plaios/core/domain";
import type { DisplayBinding, PairingCode } from "./types.js";
import { binding } from "./validation.js";

const PAIRING_MS = 5 * 60_000;
const DISPLAY_LIMIT = 24;
const structure: DatabaseStructure = {
  tables: {
    displays: {
      columns: {
        id: { type: "string", required: true },
        ownerId: { type: "string", required: true },
        tokenHash: { type: "string", required: true },
        route: { type: "string", required: true },
        binding: { type: "json", required: true },
        pairedAt: { type: "string", required: true },
      },
      indexes: [
        { columns: ["ownerId", "tokenHash"], unique: true },
        { columns: ["ownerId", "route"], unique: true },
      ],
    },
  },
};

type Row = DatabaseRecord & {
  id: string;
  ownerId: string;
  tokenHash: string;
  route: string;
  binding: DisplayBinding;
  pairedAt: string;
};

function route({ channel, device, room, shared }: DisplayBinding): string {
  return JSON.stringify([channel, device, room, shared]);
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

interface PendingCode {
  hash: Buffer;
  binding: DisplayBinding;
  expires: number;
  timer: NodeJS.Timeout;
}

export class Displays {
  #pending?: PendingCode;
  #ready?: Promise<void>;
  #generation = 0;

  constructor(private readonly database: Database, private readonly ownerId: string | undefined) {}

  async init() {
    this.#ready ??= this.database.init(structure).catch(() => {
      this.#ready = undefined;
      throw new Error("Cannot initialize the display registry.");
    });

    await this.#ready;
  }

  get pairingExpiresAt() {
    if (this.#pending && this.#pending.expires <= Date.now()) this.cancelCode();

    if (this.#pending) return new Date(this.#pending.expires).toISOString();
  }

  async list() {
    if (!this.ownerId) return [];

    await this.init();

    const rows = await this.database.get<Row>("displays", {
      where: { ownerId: this.ownerId },
      limit: DISPLAY_LIMIT + 1,
    });

    if (rows.length > DISPLAY_LIMIT) {
      throw new Error("Too many paired displays.");
    }

    return rows.map(({ id, binding: value, pairedAt }) => ({ id, ...binding(value), pairedAt }));
  }

  async issueCode(input: DisplayBinding): Promise<PairingCode> {
    const target = binding(input);
    const request = ++this.#generation;
    const entries = await this.list();

    if (request !== this.#generation) {
      throw new Error("Pairing cancelled.");
    }

    if (!this.ownerId || entries.length >= DISPLAY_LIMIT || entries.some((item) => route(item) === route(target))) {
      throw new Error("Display route unavailable. Revoke an existing pairing before reusing it.");
    }

    this.cancelCode();

    const code = String(randomInt(100_000_000)).padStart(8, "0");
    const expires = Date.now() + PAIRING_MS;
    this.#pending = {
      hash: digest(code),
      binding: target,
      expires,
      timer: setTimeout(() => this.cancelCode(), PAIRING_MS).unref(),
    };

    return { code, expiresAt: new Date(expires).toISOString() };
  }

  cancelCode() {
    this.#generation++;
    clearTimeout(this.#pending?.timer);
    this.#pending = undefined;
  }

  async redeem(code: string) {
    const pending = this.#pending;

    if (!pending || !this.ownerId || pending.expires <= Date.now()) return;

    if (!timingSafeEqual(digest(code), pending.hash)) return;

    // Claim the one-use code before the first await, including concurrent HTTP requests.
    this.cancelCode();

    const token = randomBytes(32).toString("base64url");
    const displayId = randomUUID();
    const target = pending.binding;

    await this.database.add<Row>("displays", {
      id: displayId,
      ownerId: this.ownerId,
      tokenHash: digest(token).toString("hex"),
      route: route(target),
      binding: target,
      pairedAt: new Date().toISOString(),
    });

    return { displayId, name: target.name, token };
  }

  async authenticate(header?: string): Promise<string | undefined> {
    const token = header?.match(/^Bearer ([\w-]{43})$/)?.[1];

    if (!token || !this.ownerId) return;

    const [row] = await this.database.get<Row>("displays", {
      where: { ownerId: this.ownerId, tokenHash: digest(token).toString("hex") },
      limit: 1,
    });

    return row?.id;
  }

  async revoke(id: string): Promise<boolean> {
    if (!this.ownerId || typeof id !== "string" || id.length !== 36) return false;

    const removed = await this.database.delete("displays", { where: { id, ownerId: this.ownerId } });

    return removed === 1;
  }

  async resolve({ channel, device, room }: DisplayOrigin, shared: boolean) {
    const targets = (await this.list()).filter((item) =>
      item.shared === shared
      && item.channel === channel
      && (!item.device || item.device === device)
      && (!item.room || item.room === room),
    );

    if (targets.length !== 1) {
      return { reason: targets.length ? "AMBIGUOUS_DISPLAY" : "NO_PAIRED_DISPLAY" };
    }

    return { id: targets[0].id };
  }
}
