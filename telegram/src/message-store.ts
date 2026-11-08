import type { Database } from "@plaios/core/domain";

export type StoredMessageRole = "user" | "assistant";
export type StoredMessageKind = "text" | "voice" | "audio" | "video_note" | "photo";

export interface StoredTelegramMessage {
  id: string;
  chatId: string;
  messageId: number;
  role: StoredMessageRole;
  kind: StoredMessageKind;
  text: string;
  sessionId?: string;
  createdAt: Date;
}

const TABLE = "messages";
const KEEP = 1_000;
const KEEP_IN_MEMORY = 200;

/**
 * Remembers what was said in Telegram messages the Bot API cannot give back later:
 * the assistant's own replies and voice transcripts, so replying to them carries reliable context.
 * Without a database it falls back to memory (lost on restart).
 */
export class TelegramMessageStore {
  private readonly memory = new Map<string, StoredTelegramMessage>();
  private ready?: Promise<void>;

  constructor(private readonly database?: Database) {}

  async save(message: Omit<StoredTelegramMessage, "id">): Promise<void> {
    const stored = { ...message, id: messageKey(message.chatId, message.messageId) };
    if (!this.database) return this.remember(stored);
    await this.init();
    await this.database.set(TABLE, stored.id, { ...stored });
    const stale = await this.database.get<StoredTelegramMessage & Record<string, unknown>>(TABLE, { orderBy: [{ field: "createdAt", direction: "desc" }], offset: KEEP });
    await Promise.all(stale.map((row) => this.database!.delete(TABLE, row.id)));
  }

  async find(chatId: string, messageId: number): Promise<StoredTelegramMessage | undefined> {
    const id = messageKey(chatId, messageId);
    if (!this.database) return this.memory.get(id);
    await this.init();
    return this.database.get<StoredTelegramMessage & Record<string, unknown>>(TABLE, id);
  }

  private remember(message: StoredTelegramMessage): void {
    this.memory.delete(message.id);
    this.memory.set(message.id, message);
    for (const key of [...this.memory.keys()].slice(0, Math.max(0, this.memory.size - KEEP_IN_MEMORY))) this.memory.delete(key);
  }

  private init(): Promise<void> {
    this.ready ??= this.database!.init({
      tables: {
        [TABLE]: {
          primaryKey: "id",
          columns: {
            id: { type: "string", required: true },
            chatId: { type: "string", required: true },
            messageId: { type: "number", required: true },
            role: { type: "string", required: true },
            kind: { type: "string", required: true },
            text: { type: "string", required: true },
            sessionId: { type: "string" },
            createdAt: { type: "datetime", required: true },
          },
          indexes: [{ columns: ["createdAt"] }],
        },
      },
    }).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }
}

function messageKey(chatId: string, messageId: number): string {
  return `${chatId}:${messageId}`;
}
