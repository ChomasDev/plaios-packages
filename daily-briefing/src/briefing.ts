import type { MainEntry } from "@plaios/core/domain";
import type { Briefing, BriefingSettings, Highlight } from "./contracts.js";

const priority = { attention: 0, busy: 1, ok: 2, idle: 3 };
const titles = { attention: "Needs attention", busy: "In progress", ok: "Update", idle: "Idle" };
const maxSources = 64;
const maxHighlights = 12;
const maxDetails = 4;
const maxNotification = 3500;

function validSource(value: unknown): value is string {
  return typeof value === "string" && /^[\w@][\w.:/@+-]{0,159}$/.test(value)
    && !/^(?:input:daily-briefing|daily-briefing\.input)(?::\d+)?$/.test(value);
}

export function checkSettings(value: BriefingSettings): void {
  if (!value || Object.keys(value).length !== 5 || typeof value.enabled !== "boolean") {
    throw new Error("Provide the daily schedule, output channel and selected sources.");
  }

  if (typeof value.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)) {
    throw new Error("Enter a time between 00:00 and 23:59.");
  }

  try {
    if (typeof value.timezone !== "string" || !/^[a-zA-Z][\w+./-]{0,79}$/.test(value.timezone)) {
      throw new RangeError();
    }

    localTime(new Date(), value.timezone);
  } catch {
    throw new Error("Enter a valid IANA time zone such as Europe/Rome.");
  }

  const { preferredOutputChannel, sources } = value;

  if (preferredOutputChannel !== null && (typeof preferredOutputChannel !== "string"
      || !/^[\w][\w.-]{0,63}$/.test(preferredOutputChannel))) {
    throw new Error("Use a channel name or leave notifications off.");
  }

  if (sources !== null && (!Array.isArray(sources) || sources.length > maxSources
      || !sources.every(validSource) || new Set(sources).size !== sources.length)) {
    throw new Error("Select up to 64 distinct sources.");
  }
}

export function localTime(now: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(({ type, value }) => [type, value]));

  return { date: [parts.year, parts.month, parts.day].join("-"), time: parts.hour + ":" + parts.minute };
}

function text(value: unknown, length = 180): string {
  if (typeof value !== "string") return "";

  const clean = value.slice(0, 2048).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim()
    .replace(/\b(?:sk-|github_pat_|gh[pousr]_|xox[baprs]-|AKIA|AIza)[\w-]{8,}/gi, "[redacted]")
    .replace(/\b(?:bearer\s+|(?:password|token|secret|api[_-]?key)\s*[:=]\s*)\S+/gi, "[redacted]");

  return clean.length <= length ? clean : clean.slice(0, length - 1) + "…";
}

export function sourcesFor(entries: readonly MainEntry[]) {
  const unique = new Map<string, MainEntry>();

  for (const entry of entries) {
    if (!validSource(entry?.instanceId) || !text(entry.summary?.title)) continue;

    unique.set(entry.instanceId, entry);
  }

  return [...unique.values()];
}

export function sourceLabel({ instanceId, summary }: MainEntry) {
  return { instanceId, title: text(summary.title, 90) };
}

function urgent(status?: string) {
  return /^(attention|critical|failed|blocked|overdue|urgent|error)$/i.test(status ?? "");
}

function highlight(entry: MainEntry): Highlight {
  const { summary } = entry;
  const items = [...(summary.items ?? [])].sort((a, b) => Number(urgent(b.status)) - Number(urgent(a.status)));
  const status = urgent(items[0]?.status) ? "attention" : summary.status ?? "ok";
  const details = items.slice(0, maxDetails).map((item) => {
    const title = text(item.title);
    const detail = text(item.detail);
    const status = text(item.status, 32);

    return text([title, detail, status].filter(Boolean).join(" — "));
  });
  const metrics = (summary.metrics ?? []).slice(0, 5).map(({ label, value }) => {
    const metric = typeof value === "number" ? String(value) : text(value);

    return [text(label), metric].join(" ");
  });

  details.push(text(metrics.join(", ")), text(summary.description));

  return {
    ...sourceLabel(entry),
    status,
    details: [...new Set(details.filter(Boolean))].slice(0, maxDetails),
  };
}

export function prepare(entries: readonly MainEntry[], sources: string[] | null): Briefing {
  const highlights = entries
    .filter(({ instanceId }) => sources === null || sources.includes(instanceId))
    .map(highlight)
    .filter((entry) => entry.status !== "idle")
    .sort((a, b) => priority[a.status] - priority[b.status] || a.instanceId.localeCompare(b.instanceId))
    .slice(0, maxHighlights);

  return { generatedAt: new Date().toISOString(), highlights };
}

export function notification(date: string, briefing: Briefing) {
  const sections = briefing.highlights.map(({ title, details, status }) => [
    titles[status] + " — " + title,
    ...details.map((detail) => "• " + detail),
  ].join("\n"));
  const body = ["Daily briefing · " + date, ...sections].join("\n\n");

  return body.length <= maxNotification ? body : body.slice(0, maxNotification - 1) + "…";
}
