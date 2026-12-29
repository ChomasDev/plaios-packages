import type { MemoryEntry } from "@plaios/core/domain";

const TOTAL_CHARS = 4_000;
const LINE_CHARS = 500;
const MINUTE_MS = 60_000;

/** The last things said in the calls before this one, oldest first. Empty when there was none. */
export function rememberedCalls(entries: readonly MemoryEntry[], now: number): string {
  const newest = [...entries].sort((left, right) => timeOf(right) - timeOf(left));
  const calls = new Map<string, { endedAt: number; lines: string[] }>();
  let size = 0;

  for (const entry of newest) {
    const line = `${entry.metadata?.role === "user" ? "user" : "assistant"}: ${textOf(entry)}`;
    size += line.length;
    if (size > TOTAL_CHARS) break;

    const id = entry.sessionId ?? "";
    const call = calls.get(id) ?? { endedAt: timeOf(entry), lines: [] };
    call.lines.unshift(line);
    calls.set(id, call);
  }

  if (!calls.size) return "";

  const told = [...calls.values()].reverse().map(({ endedAt, lines }) => `Call that ended ${ago(now - endedAt)}:\n${lines.join("\n")}`);

  return `What you and the user said in your last voice calls, oldest first. Those requests are closed.\n${told.join("\n\n")}`;
}

function textOf({ content }: MemoryEntry): string {
  const text = (typeof content === "string" ? content : JSON.stringify(content)).replace(/\s+/g, " ").trim();

  return text.length > LINE_CHARS ? `${text.slice(0, LINE_CHARS)}…` : text;
}

function timeOf({ createdAt }: MemoryEntry): number {
  return new Date(createdAt).getTime();
}

/** Relative, because the model knows neither the time zone of the user nor the time. */
function ago(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.round(minutes / 60);

  return hours < 48 ? `${hours} hours ago` : `${Math.round(hours / 24)} days ago`;
}
