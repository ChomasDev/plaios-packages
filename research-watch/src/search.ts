import { createHash, randomUUID } from "node:crypto";
import type { CapabilityCatalog } from "@plaios/core/domain";
import { maxTopicLength, type Source } from "./manifest.js";

const maxResults = 8;
const searchTimeout = 30_000;
const day = 86_400_000;
const commonWords = new Set([
  "a", "an", "and", "for", "from", "in", "latest", "news", "of", "on", "the", "to", "with",
  "con", "da", "del", "della", "di", "e", "gli", "il", "la", "le", "notizie", "per", "su", "ultime",
]);

export class ResearchError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function words(value: string) {
  return value.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
}

function terms(topic: string) {
  return [...new Set(words(topic).filter((word) => !commonWords.has(word)))];
}

export function topicName(value: unknown): string {
  const name = typeof value === "string" ? value.normalize("NFC").trim().replace(/\s+/gu, " ") : "";
  if (!name || name.length > maxTopicLength || /[\p{Cc}\p{Cf}]|:\/\//u.test(name) || !terms(name).length) {
    throw new ResearchError("VALIDATION_ERROR", "Enter a topic or keywords up to 160 characters, without URLs.");
  }

  return name;
}

function sourceUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2_048 || !/^https:\/\//i.test(value)) return;

  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return;

  const host = url.hostname.replace(/\.$/, "");
  if (!/^[\w.-]+\.[a-z][a-z0-9-]+$/i.test(host) || /\.(?:local|lan|localhost|internal|home)$/i.test(host)) {
    return;
  }

  url.hostname = host;
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "");

  for (const key of [...url.searchParams.keys()]) {
    if (/(?:token|password|signature|secret|api[_-]?key|^key$|^auth$)/i.test(key)) return;

    if (/^(?:utm_.*|fbclid|gclid|msclkid|mc_cid|mc_eid|ref|ref_src)$/i.test(key)) {
      url.searchParams.delete(key);
    }
  }

  url.searchParams.sort();

  return url.href;
}

function text(value: unknown, limit: number) {
  if (typeof value !== "string") return "";

  return value.slice(0, limit * 2).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, limit);
}

function source(raw: unknown, keywords: string[], now: number): Source | undefined {
  if (!raw || typeof raw !== "object") return;

  const page = raw as Record<string, unknown>;
  const url = sourceUrl(page.url);
  const title = text(page.title, 180);
  if (!url || !title) return;

  const snippet = text(page.snippet, 320);
  const tokens = new Set(words(`${title} ${snippet}`));
  const matches = keywords.filter((keyword) => tokens.has(keyword)).length;
  if (matches < Math.ceil(keywords.length * 0.6)) return;

  const publishedAt = typeof page.date === "string" && page.date ? Date.parse(page.date) : null;
  if (publishedAt !== null && (!Number.isFinite(publishedAt) ||
      publishedAt < now - 7 * day || publishedAt > now + day)) return;

  return { url, title, snippet, publishedAt, foundAt: now };
}

function fingerprint(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}

export function selectSources(items: unknown[], topic: string, previous: string[], now: number) {
  const keywords = terms(topic);
  const seen = new Set(previous);
  const newSources: Source[] = [];

  for (const item of items.slice(0, maxResults)) {
    const found = source(item, keywords, now);
    if (!found) continue;

    const url = fingerprint(found.url);
    const title = fingerprint(words(found.title).join(" "));
    if (seen.has(url) || seen.has(title)) continue;

    seen.add(url);
    seen.add(title);
    newSources.push(found);
  }

  return { newSources, seen: [...seen].slice(-512) };
}

async function search(
  discovery: CapabilityCatalog | undefined,
  query: string,
  userId: string,
  signal: AbortSignal,
) {
  const capability = await discovery?.get("web.search");
  signal.throwIfAborted();

  if (capability?.manifest?.id !== "web.search" || capability.manifest.execution?.requiresApproval) {
    throw new ResearchError("SEARCH_UNAVAILABLE", "Enable a web.search provider that permits unattended searches.");
  }

  const response = await capability.execute({
    query,
    maxResults,
    country: null,
    searchRecencyFilter: "week",
    searchDomainFilter: null,
    searchLanguageFilter: null,
    searchContextSize: "low",
  }, {
    runId: randomUUID(),
    callId: randomUUID(),
    userId,
    startedAt: new Date(),
    signal,
  });

  if (response?.success !== true) {
    throw new ResearchError("SEARCH_FAILED", "Web search failed. Check the provider and try again.");
  }

  const data = response.data as { results?: unknown } | null;
  if (!Array.isArray(data?.results)) {
    throw new ResearchError("SEARCH_INVALID_RESPONSE", "Web search returned unreadable results.");
  }

  return data.results as unknown[];
}

export async function searchTopic(
  discovery: CapabilityCatalog | undefined,
  query: string,
  userId: string,
  signal: AbortSignal,
) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), searchTimeout);
  const combined = AbortSignal.any([signal, timeout.signal]);
  const cancelled = new Promise<never>((_, reject) => {
    combined.onabort = () => reject(combined.reason);
  });

  try {
    // Providers may honor cancellation only before the request starts.
    return await Promise.race([search(discovery, query, userId, combined), cancelled]);
  } catch (error) {
    if (signal.aborted) throw new ResearchError("ABORTED", "Search cancelled.");

    if (timeout.signal.aborted) {
      throw new ResearchError("SEARCH_TIMEOUT", "Web search did not respond within 30 seconds.");
    }

    if (error instanceof ResearchError) throw error;

    throw new ResearchError("SEARCH_FAILED", "Web search failed. Check the provider and try again.");
  } finally {
    clearTimeout(timer);
    combined.onabort = null;
  }
}
