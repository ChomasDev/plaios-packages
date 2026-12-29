/** Counters only. No chat identifiers, message text or tool data in the bridge. */
export interface TelegramStatus {
  connected: boolean;
  lastPolledAt?: string;
  waiting: number;
  receivedCount: number;
  inputDebounceMs: number;
  sentCount: number;
  lastSentAt?: string;
  maxReplyBubbles: number;
  bubbleDelayMs: number;
  silentFollowups: boolean;
}

export function localTime(iso: string | undefined) {
  return iso ? new Date(iso).toLocaleString() : "—";
}
