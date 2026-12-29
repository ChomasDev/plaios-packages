import type { CapabilityExecutionContext } from "@plaios/core/domain";
import type { MediaKind } from "./attachment.js";

export function inOwnerChat(context: CapabilityExecutionContext, chatId: string): boolean {
  const { metadata, sessionId, userId } = context;
  const prefix = "telegram-" + chatId + "-";
  return metadata?.channel === "telegram"
    && (metadata.guest === undefined || metadata.guest === false)
    && (metadata.chatId === undefined || String(metadata.chatId) === chatId)
    && (metadata.telegramUserId === undefined || String(metadata.telegramUserId) === chatId)
    && typeof userId === "string" && Boolean(userId.trim())
    && typeof sessionId === "string" && sessionId.startsWith(prefix)
    && /^[\w-]+$/.test(sessionId.slice(prefix.length));
}

// A conservative check for common requests. The model still decides whether a file is appropriate.
function asksForDelivery(text: string): boolean {
  if (/\b(non|senza|mai|evita|annulla|never|don't|do not|without|whatsapp|e-?mail|slack)\b/.test(text)) return false;
  return /\b(mandami|inviami|spediscimi|passami|allega(?:mi)?|condividimi|inoltrami|send me|send it to me|attach)\b/.test(text)
    || /\b(manda|invia|allega|passa|spedi)r?m(i|el[oaie])\b/.test(text)
    || /\bmi (puoi |potresti )?(mandi|invii|alleghi|spedisci|manderesti|invieresti|inviare|mandare|allegare)\b/.test(text)
    || (/\b(manda|invia|inoltra|condividi|send|upload)\b/.test(text) && /\b(qui|telegram|in chat|here)\b/.test(text));
}

function extension(value: string) {
  if (value === "jpeg") return "jpg";
  if (value === "markdown") return "md";
  return value;
}

/** Ignore quoted instructions, the Telegram reply context and generated photo paths. */
export function requestedAttachment(original: unknown, kind: MediaKind, filename: string): boolean {
  if (typeof original !== "string") return false;
  const request = original.trim()
    .replace(/^\[In reply to [\s\S]*\[End of replied-to message\]\s*/i, "")
    .replace(/\n\[(?:Photo|\d+ photos) saved on the server,[\s\S]*$/i, "")
    .replace(/"[^"]*"|«[^»]*»|“[^”]*”|\x60[^\x60]*\x60|(?:^|\s)'[^']*'/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  if (request.startsWith("[in reply to ") || !asksForDelivery(request)) return false;

  const formats = request.match(/\b(jpg|jpeg|png|mp4|pdf|txt|md|csv|markdown)\b/g);
  if (formats) return formats.map(extension).includes(extension(filename.split(".")[1]!.toLowerCase()));

  const photo = /\b(foto|immagin[ei]|render|screenshot|grafic[oi]|photo|image|picture)\b/.test(request);
  const video = /\b(video|clip|filmat[oi])\b/.test(request);
  if (photo || video) return (photo && kind === "photo") || (video && kind === "video");
  return /\b(files?|document[oi]?|allegat[oi]|attachment)\b/.test(request);
}
