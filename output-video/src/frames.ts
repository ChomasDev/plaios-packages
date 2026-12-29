import { randomUUID } from "node:crypto";
import type { DisplayContent, DisplayFrame } from "@plaios/core/domain";
import type { Delivery } from "./types.js";

const POLL_MS = 20_000;
const ONLINE_MS = POLL_MS * 2 + 5_000;
const MAX_FRAME_BYTES = 256 * 1024;

type PollResult = DisplayFrame | 204 | 401 | 409 | 503;

interface PendingFrame {
  frame: DisplayFrame;
  deadline: number;
  sent: boolean;
  finish(reason?: string): void;
}

interface Slot {
  lastSeen?: number;
  pending?: PendingFrame;
  accepted?: { id: string; expires: number };
  poll?: (result: PollResult) => void;
}

/** One in-memory frame and one live poll per display. Drop the payload on every terminal outcome. */
export class Frames {
  readonly #slots = new Map<string, Slot>();
  readonly #waitMs: number;
  readonly #timeoutReason: string;

  constructor(private readonly ttlMs: number, ackTimeoutMs: number) {
    this.#waitMs = Math.min(ttlMs, ackTimeoutMs);
    this.#timeoutReason = ttlMs <= ackTimeoutMs ? "EXPIRED" : "ACK_TIMEOUT";
  }

  #slot(id: string) {
    const slot: Slot = this.#slots.get(id) ?? {};

    this.#slots.set(id, slot);

    // Enforce the deadline even if an overloaded event loop delays the timer callback.
    if (slot.pending && slot.pending.deadline <= Date.now()) slot.pending.finish(this.#timeoutReason);

    if (slot.accepted && slot.accepted.expires <= Date.now()) slot.accepted = undefined;

    return slot;
  }

  status(id: string) {
    const lastSeen = this.#slots.get(id)?.lastSeen;

    if (!lastSeen) return { online: false };

    return {
      online: Date.now() - lastSeen < ONLINE_MS,
      lastSeenAt: new Date(lastSeen).toISOString(),
    };
  }

  async present(id: string, content: DisplayContent, signal?: AbortSignal): Promise<Delivery> {
    if (signal?.aborted) return { delivered: false, reason: "CANCELLED" };

    const now = Date.now();
    const expires = now + this.ttlMs;
    const deadline = now + this.#waitMs;
    const frame = {
      ...content,
      id: randomUUID(),
      expiresAt: new Date(expires).toISOString(),
    };

    // Escaping can expand an otherwise valid list past the desktop client's limit.
    if (Buffer.byteLength(JSON.stringify(frame)) > MAX_FRAME_BYTES) {
      return { delivered: false, reason: "FRAME_TOO_LARGE" };
    }

    const slot = this.#slot(id);
    slot.pending?.finish("REPLACED");
    slot.accepted = undefined;

    return new Promise((resolve) => {
      const cancel = () => finish("CANCELLED");
      const timeout = setTimeout(() => finish(this.#timeoutReason), this.#waitMs);

      function finish(reason?: string) {
        if (slot.pending?.frame.id !== frame.id) return;

        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
        slot.pending = undefined;

        if (!reason) slot.accepted = { id: frame.id, expires };

        resolve(reason ? { delivered: false, reason } : { delivered: true });
      }

      slot.pending = { frame, deadline, finish, sent: Boolean(slot.poll) };
      signal?.addEventListener("abort", cancel, { once: true });
      slot.poll?.(frame);
    });
  }

  async poll(id: string, after: string | undefined, signal: AbortSignal): Promise<PollResult> {
    if (signal.aborted) return 204;

    const slot = this.#slot(id);

    if (slot.poll) return 409;

    slot.lastSeen = Date.now();

    if (slot.pending && after !== slot.pending.frame.id) {
      slot.pending.sent = true;

      return slot.pending.frame;
    }

    return new Promise((resolve) => {
      const idle = () => finish(204);
      const timeout = setTimeout(idle, POLL_MS);

      function finish(result: PollResult) {
        clearTimeout(timeout);
        signal.removeEventListener("abort", idle);
        slot.poll = undefined;
        resolve(result);
      }

      slot.poll = finish;
      signal.addEventListener("abort", idle, { once: true });
    });
  }

  acknowledge(id: string, frameId: string): boolean {
    const slot = this.#slot(id);

    if (slot.accepted?.id === frameId) return true;

    if (!slot.pending?.sent || slot.pending.frame.id !== frameId) return false;

    slot.lastSeen = Date.now();
    slot.pending.finish();

    return true;
  }

  remove(id: string, closing = false) {
    const slot = this.#slots.get(id);

    slot?.poll?.(closing ? 503 : 401);
    slot?.pending?.finish(closing ? "SERVER_CLOSED" : "REVOKED");
    this.#slots.delete(id);
  }

  close() {
    for (const id of this.#slots.keys()) this.remove(id, true);
  }
}
