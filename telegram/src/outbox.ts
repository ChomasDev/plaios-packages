import { setTimeout as wait } from "node:timers/promises";
import type { OutputContent } from "@plaios/core/domain";
import { replyBubbles } from "./replies.js";
import { TelegramApi, TelegramRateLimit } from "./telegram-api.js";
import type { TelegramMessage } from "./types.js";

export interface TelegramTurn {
  threadId?: number;
  sessionId: string;
  inputId: string;
  userId?: string;
  typing?: () => void;
  active: boolean;
  writing?: boolean;
  progressSent?: boolean;
  answered?: boolean;
}

interface Options {
  api: TelegramApi;
  chatId: string;
  maxBubbles: number;
  delayMs: number;
  silentFollowups: boolean;
  sent(message: TelegramMessage | undefined, text: string, sessionId?: string): Promise<void>;
}

/** Serialize whole replies, including proactive sends from other inputs. */
export class TelegramOutbox {
  private tail = Promise.resolve();
  private nextSendAt = 0;
  sentCount = 0;
  lastSentAt?: string;

  constructor(private readonly options: Options) {}

  get settings() {
    return { bubbleDelayMs: this.options.delayMs, silentFollowups: this.options.silentFollowups };
  }

  write(content: OutputContent, turn?: TelegramTurn): Promise<void> {
    return this.enqueue(async () => {
      let count = 0;
      if (turn) turn.writing = true;
      try {
        for await (const text of replyBubbles(content, this.options.maxBubbles)) {
          const continuation = count > 0 || turn?.answered === true;
          if (continuation) turn?.typing?.();
          await this.send(text, turn, continuation && this.options.silentFollowups);
          if (turn) turn.answered = true;
          count++;
        }
      } finally {
        if (turn) turn.writing = false;
      }
    });
  }

  progress(text: string, turn: TelegramTurn): Promise<void> {
    // When the provider calls a tool as we pull the next stream chunk, this
    // turn already owns the queue. Enqueuing behind itself would deadlock.
    const deliver = async () => {
      if (!turn.active || turn.answered) throw new Error("Telegram turn has already ended");
      await this.send(text, turn, true);
      turn.typing?.();
    };
    return turn.writing ? deliver() : this.enqueue(deliver);
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }

  private async send(text: string, turn: TelegramTurn | undefined, silent: boolean): Promise<void> {
    const { api, chatId, delayMs } = this.options;
    for (let attempt = 0; ; attempt++) {
      const remaining = this.nextSendAt - Date.now();
      if (remaining > 0) await wait(remaining);
      let message: TelegramMessage | undefined;
      try {
        message = await api.sendMessage(chatId, text, { threadId: turn?.threadId, silent });
      } catch (error) {
        // Only a rejection with a definite retry window is safe to repeat.
        if (!(error instanceof TelegramRateLimit)) throw error;
        this.nextSendAt = Date.now() + error.retryMs;
        if (attempt || error.retryMs > 60_000) throw error;
        continue;
      }
      this.nextSendAt = Date.now() + delayMs;
      this.sentCount++;
      this.lastSentAt = new Date().toISOString();
      await this.options.sent(message, text, turn?.sessionId);
      return;
    }
  }
}
