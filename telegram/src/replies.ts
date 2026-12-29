import type { OutputContent } from "@plaios/core/domain";

const LIMIT = 4_096;
const PROSE_LENGTH = 600;

/** A blank line is a message boundary. Single newlines keep lists together.
 * The final bubble absorbs remaining paragraphs up to Telegram's hard limit. */
export async function* replyBubbles(content: OutputContent, maxBubbles: number) {
  let buffer = "";
  let sent = 0;
  for await (const chunk of typeof content === "string" ? [content] : content) {
    buffer += chunk;
    while (buffer) {
      const cut = sent + 1 < maxBubbles ? naturalBreak(buffer) : 0;
      const end = cut || hardBreak(buffer);
      if (!end) break;
      const text = buffer.slice(0, end).trim();
      buffer = buffer.slice(end).trimStart();
      if (text) {
        sent++;
        yield text;
      }
    }
  }
  const last = buffer.trim();
  if (last) yield last;
}

/** A provider may produce a wall of prose even when asked for paragraphs.
 * Prefer a finished sentence there. Leave structured lines and links alone. */
function naturalBreak(text: string): number {
  const start = text.slice(0, PROSE_LENGTH);
  if (start.length === PROSE_LENGTH && !/[\n\r]/.test(start) && !/^\s*(?:[-*#>]|\d+\.)/.test(start)) {
    const sentences = start.matchAll(/[.!?…]["”)]?[ \t]+(?=\p{Lu})/gu);
    for (const match of sentences) {
      if (match.index >= 260) return match.index + match[0].length;
    }
  }
  if (!text.includes("\n")) return 0;
  // Keep a list with its lead-in and preserve blank lines inside fenced examples.
  const prefix = text.slice(0, 2 * LIMIT + 2);
  let fence: string | undefined;
  for (const match of prefix.matchAll(/^[ \t]*(```|~~~)|\r?\n[ \t]*\r?\n/gm)) {
    if (match[1]) {
      if (!fence) fence = match[1];
      else if (fence === match[1]) fence = undefined;
      continue;
    }
    if (fence) continue;
    const paragraph = prefix.slice(0, match.index).trim();
    if (!paragraph || paragraph.endsWith(":")) continue;
    if ([...paragraph].length > LIMIT) return 0;
    return match.index + match[0].length;
  }
  return 0;
}

/** A Telegram character is a Unicode code point, not a JS string index. */
function hardBreak(text: string): number {
  if (text.length <= LIMIT) return 0;
  const points = [...text.slice(0, LIMIT * 2 + 2)];
  if (points.length <= LIMIT) return 0;
  const head = points.slice(0, LIMIT).join("");
  const newline = head.lastIndexOf("\n");
  const space = head.lastIndexOf(" ");
  const floor = head.length * 0.7;
  return newline >= floor ? newline : space >= floor ? space : head.length;
}
