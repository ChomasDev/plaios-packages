import { isIP } from "node:net";
import type {
  CapabilityExecutionContext,
  DisplayContent,
  DisplayOrigin,
  JsonSchema,
} from "@plaios/core/domain";
import type { DisplayBinding } from "./types.js";

export function integer(value: unknown, min: number, max: number, key: string): number {
  const count = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;

  if (typeof count !== "number" || !Number.isInteger(count) || count < min || count > max) {
    throw new Error(key + " must be an integer from " + min + " to " + max + ".");
  }

  return count;
}

export function privateHost(host: string): string {
  if (host === "localhost" || host === "127.0.0.1") return "127.0.0.1";

  if (isIP(host) === 6 && (host === "::1" || /^f[cd][0-9a-f]{2}:/i.test(host))) return host;

  if (isIP(host) === 4) {
    const [a, b] = host.split(".").map(Number);

    if (a === 127 || a === 10 || (a === 192 && b === 168)) return host;

    if ((a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)) return host;
  }

  throw new Error("host must be a loopback or private IP address.");
}

export function httpsOrigin(value: string): string {
  if (typeof value !== "string" || !/^https:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d+)?\/?$/i.test(value)) {
    throw new Error("An exact HTTPS origin without credentials or paths is required.");
  }

  const url = URL.parse(value);

  if (!url || !url.hostname) {
    throw new Error("Invalid HTTPS origin.");
  }

  return url.origin;
}

export function mediaOrigins(value: string | readonly string[] = ""): readonly string[] {
  const parts = typeof value === "string" ? value.split(",") : value;

  if (!Array.isArray(parts) || parts.length > 32 || parts.some((item) => typeof item !== "string")) {
    throw new Error("Use up to 32 exact HTTPS media origins.");
  }

  const origins = new Set(parts.map((part) => part.trim()).filter(Boolean).map(httpsOrigin));

  // The TV receiver accepts only HTTPS media on the default port.
  if ([...origins].some((origin) => new URL(origin).port)) {
    throw new Error("Media origins must use HTTPS port 443.");
  }

  return [...origins];
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && Boolean(value.trim()) && !value.includes("\0");
}

function identity(value: unknown): value is string {
  return text(value, 96) && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
}

export function owner(value: unknown): string | undefined {
  return identity(value) && !/^(?:guest|anon|anonymous|unknown)$/i.test(value) ? value : undefined;
}

export function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return record(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.hasOwn(value, key));
}

function validRoute(input: Record<string, unknown>) {
  return identity(input.channel)
    && /^[a-z0-9][a-z0-9._:-]*$/i.test(input.channel)
    && (input.device === undefined || identity(input.device))
    && (input.room === undefined || identity(input.room));
}

export function binding(input: DisplayBinding): DisplayBinding {
  const allowed = ["name", "channel", "device", "room", "shared"];

  if (!record(input) || !identity(input.name) || !validRoute(input)
    || typeof input.shared !== "boolean" || Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new Error("Choose a display name, an input and a valid privacy setting.");
  }

  const { name, channel, device, room, shared } = input;

  return { name, channel, device, room, shared };
}

function guest(input: Record<string, unknown>) {
  return input.guest !== undefined && input.guest !== false;
}

export function trustedOrigin(input: unknown, ownerId?: string): input is DisplayOrigin {
  return Boolean(ownerId)
    && record(input)
    && input.userId === ownerId
    && (input.ownerId === undefined || input.ownerId === ownerId)
    && !guest(input)
    && validRoute(input)
    && text(input.originalText, 32_768);
}

export function contextOrigin(context: CapabilityExecutionContext, ownerId?: string): DisplayOrigin | undefined {
  const { metadata, userId } = context;

  if (!ownerId || userId !== ownerId || !metadata || guest(metadata)) return;

  if (metadata.userId !== undefined && metadata.userId !== userId) return;

  if (metadata.ownerId !== undefined && metadata.ownerId !== ownerId) return;

  const input = {
    userId,
    channel: metadata.channel,
    device: metadata.device,
    room: metadata.room,
    originalText: metadata.originalText,
  };

  if (trustedOrigin(input, ownerId)) return input;
}

const TELEVISION = /\b(?:tv|televisor[ei]|television[ei]?|tele)\b/i;
const REQUEST = /^(?:(?:per favore|please|puoi|potresti|can you|could you)[, ]+)*(?:mostra(?:mi|re|lo|la|li|le)?|fammi vedere|visualizza(?:re|lo|la)?|proietta(?:re|lo|la)?|metti(?:lo|la)?|pulisci|cancella|show|display|cast|put|clear)\b/i;
const ON_TV = /\b(?:su|sulla|sul|in|alla|on|to)\s+(?:(?:la|il|the|my|mia|mio|apple|smart)\s+)*(?:tv|televisor[ei]|television[ei]?|tele)\b/i;
const UNCERTAIN = /["“”«»\n;:]|[?!.].|\b(?:non|mai|senza|oppure|invece|tranne|se|forse|poi|ma|e|ed|not|never|unless|if|or|but|and|instead|later|don't)\b/i;
const TV_GUIDE = /\b(?:cosa|che cosa|programmi?|programma|palinsesto|quali|what|guide|listings|shows)\b/i;

// A TV mention without an unambiguous request cannot silently become a private presentation.
export function requestedAudience(originalText: string): boolean | undefined {
  const text = originalText.trim();

  if (!TELEVISION.test(text)) return false;

  if (text.length > 500 || UNCERTAIN.test(text) || TV_GUIDE.test(text)) return;

  if (!REQUEST.test(text) || !ON_TV.test(text)) return;

  return true;
}

const MAX_ITEMS = 100;
const TITLE = 160;
const LABEL = 160;
const ITEM = 512;
const BODY = 16_384;
const URL_LENGTH = 4096;

function string(maxLength: number) {
  return { type: "string", minLength: 1, maxLength };
}

function object(properties: Record<string, JsonSchema>) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}

function array(items: JsonSchema) {
  return { type: "array", items, minItems: 1, maxItems: MAX_ITEMS };
}

const kind = (...names: string[]) => ({ type: "string", enum: names });
const title = string(TITLE);

export const inputSchema = object({
  content: {
    anyOf: [
      object({ kind: kind("clear") }),
      object({ kind: kind("text"), title, body: string(BODY) }),
      object({ kind: kind("list"), title, items: array(string(ITEM)) }),
      object({ kind: kind("chart"), title, values: array(object({ label: string(LABEL), value: { type: "number" } })) }),
      object({ kind: kind("image", "video"), title, url: string(URL_LENGTH) }),
    ],
  },
});

function boundedList(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_ITEMS;
}

// Copy accepted fields before any asynchronous work. Callers must never supply frame or target IDs.
export function content(input: unknown, allowedOrigins: readonly string[]): DisplayContent | undefined {
  if (!record(input)) return;

  const { kind, title } = input;

  if (kind === "clear" && fields(input, ["kind"])) return { kind };

  if (!text(title, TITLE)) return;

  if (kind === "text" && fields(input, ["kind", "title", "body"]) && text(input.body, BODY)) {
    return { kind, title, body: input.body };
  }

  if (kind === "list" && fields(input, ["kind", "title", "items"]) && boundedList(input.items)) {
    const items = [...input.items];

    if (items.every((item) => text(item, ITEM))) return { kind, title, items };
  }

  if (kind === "chart" && fields(input, ["kind", "title", "values"]) && boundedList(input.values)) {
    const values: { label: string; value: number }[] = [];

    for (const point of input.values) {
      if (!fields(point, ["label", "value"]) || !text(point.label, LABEL)
        || typeof point.value !== "number" || !Number.isFinite(point.value)) return;

      values.push({ label: point.label, value: point.value });
    }

    return { kind, title, values };
  }

  if ((kind !== "image" && kind !== "video") || !fields(input, ["kind", "title", "url"])) return;

  if (!text(input.url, URL_LENGTH) || !/^https:\/\/[^/@\\\s]+(?:\/|$)/i.test(input.url)) return;

  const url = URL.parse(input.url);

  if (!url || url.username || url.password || !allowedOrigins.includes(url.origin)) return;

  if (url.href.length > URL_LENGTH || url.href.includes("#")) return;

  return { kind, title, url: url.href };
}
