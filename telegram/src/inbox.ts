import type { Database } from "@plaios/core/domain";
import type { TelegramMessage, TelegramUpdate } from "./types.js";

const TABLE = "inbox";
const MAX_PENDING = 100;
const MAX_GROUP = 10;
const ALBUM_WAIT_MS = 2_000;
const MAX_WAIT_MS = 6_000;
// Telegram can randomize the next update id after a week without updates.
const OFFSET_TTL_MS = 6 * 24 * 60 * 60 * 1_000;

type Entry = { message: TelegramMessage; receivedAt: number };
type State = { offset: number; updatedAt: number; pending: readonly Entry[] };

/**
 * One producer (getUpdates), one consumer (the agent). Telegram acknowledges an
 * update on the next poll. Store the cursor and the waiting messages together
 * before that poll, then claim a turn before it can have external side effects.
 */
export class TelegramInbox {
  private state: State = { offset: 0, updatedAt: 0, pending: [] };
  private committing = Promise.resolve();
  private wake?: () => void;
  private closed = false;

  constructor(
    private readonly chatId: string,
    private readonly key: string,
    private readonly debounceMs: number,
    private readonly database?: Database,
  ) {}

  async open(): Promise<void> {
    this.closed = false;
    if (!this.database) return;
    await this.database.init({
      tables: {
        [TABLE]: {
          primaryKey: "id",
          columns: {
            id: { type: "string", required: true },
            offset: { type: "number", required: true },
            updatedAt: { type: "number", required: true },
            pending: { type: "json", required: true },
          },
        },
      },
    });
    this.state = await this.database.get<State>(TABLE, this.key) ?? this.state;
  }

  get offset(): number {
    return Date.now() - this.state.updatedAt > OFFSET_TTL_MS ? 0 : this.state.offset;
  }

  get waiting(): number {
    return this.state.pending.length;
  }

  get capacity(): number {
    return Math.max(0, MAX_PENDING - this.waiting);
  }

  async accept(updates: readonly TelegramUpdate[]): Promise<void> {
    let offset = this.offset;
    const receivedAt = Date.now();
    const entries: Entry[] = [];
    for (const { update_id, message } of updates) {
      if (update_id < offset) continue;
      if (entries.length >= this.capacity) break;
      offset = update_id + 1;
      if (message && String(message.chat.id) === this.chatId) {
        entries.push({ message, receivedAt });
      }
    }
    if (offset === this.offset) return;
    await this.commit(({ pending }) => ({
      offset,
      updatedAt: receivedAt,
      pending: [...pending, ...entries],
    }));
    this.wake?.();
  }

  /** Flush the last burst immediately on a graceful shutdown. */
  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async next(): Promise<readonly TelegramMessage[] | undefined> {
    for (;;) {
      const { pending } = this.state;
      if (!pending.length && this.closed) return;
      const { count, wait } = nextGroup(pending, this.debounceMs);
      if (!this.closed && (count === 0 || wait > 0)) {
        await new Promise<void>((resolve) => {
          const timer = wait > 0 ? setTimeout(() => this.wake?.(), wait) : undefined;
          this.wake = () => {
            this.wake = undefined;
            clearTimeout(timer);
            resolve();
          };
        });
        continue;
      }
      await this.commit((current) => ({ ...current, pending: current.pending.slice(count) }));
      return pending.slice(0, count).map(({ message }) => message);
    }
  }

  /** Serialize read-modify-write without holding the lock during a model call. */
  private commit(change: (state: State) => State): Promise<void> {
    const result = this.committing.then(async () => {
      const state = change(this.state);
      await this.database?.set(TABLE, this.key, state);
      this.state = state;
    });
    this.committing = result.catch(() => {});
    return result;
  }
}

function nextGroup(entries: readonly Entry[], debounceMs: number) {
  const first = entries[0];
  if (!first) return { count: 0, wait: 0 };
  const message = first.message;
  const album = message.media_group_id;
  const delay = album ? ALBUM_WAIT_MS : isPlainText(message) ? debounceMs : 0;
  if (!delay) return { count: 1, wait: 0 };

  let count = 1;
  let previous = first;
  while (count < entries.length && count < MAX_GROUP) {
    const entry = entries[count]!;
    const item = entry.message;
    // Check send times too. Texts that arrived in the same backlog after an
    // outage can have been written minutes apart.
    if (item.from?.id !== message.from?.id ||
        item.message_thread_id !== message.message_thread_id ||
        item.media_group_id !== album ||
        (!album && !isPlainText(item)) ||
        entry.receivedAt - previous.receivedAt > delay ||
        entry.receivedAt - first.receivedAt >= MAX_WAIT_MS ||
        item.date - previous.message.date > Math.ceil(delay / 1_000) ||
        (item.date - message.date) * 1_000 >= MAX_WAIT_MS) break;
    count++;
    previous = entry;
  }
  const boundary = count < entries.length || count === MAX_GROUP;
  const deadline = Math.min(first.receivedAt + MAX_WAIT_MS, previous.receivedAt + delay);
  return { count, wait: boundary ? 0 : deadline - Date.now() };
}

function isPlainText(message: TelegramMessage): boolean {
  const text = message.text?.trim();
  return Boolean(text && !text.startsWith("/") && message.from && !message.reply_to_message &&
    !message.quote && !message.forward_origin && !message.media_group_id &&
    !message.photo && !message.voice && !message.audio && !message.video_note && !message.document);
}
