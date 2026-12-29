import type {
  CapabilityCatalog,
  CapabilityManifest,
  InputMessage,
} from "@plaios/core/domain";

const LARGE_CATALOG = 24;
const FOLLOW_UP_LENGTH = 100;
const FOLLOW_UP = /^(?:e|ed|lo|li|la|le|anche|quell[aeio]|poi|and|those|them|also|what about)\b/i;
const HISTORY_SEARCH_LENGTH = 512;
const SUMMARY_LENGTH = 2_000;

export function candidateLimit(value = 8): number {
  const count = Number(value);

  if (!Number.isInteger(count) || count < 1 || count > LARGE_CATALOG) {
    throw new RangeError("routingCandidateLimit must be an integer from 1 to 24");
  }

  return count;
}

export async function shortlist(
  discovery: CapabilityCatalog,
  catalog: readonly CapabilityManifest[],
  text: string,
  previousUserText: string | undefined,
  limit: number,
) {
  if (catalog.length < LARGE_CATALOG) return { candidates: catalog, remaining: [] };

  const remaining = new Map(catalog.map((entry) => [entry.id, entry]));
  const candidates: CapabilityManifest[] = [];

  async function addMatches(query: string) {
    let matches: readonly CapabilityManifest[];

    try {
      matches = await discovery.discover({ text: query, limit });
    } catch {
      // Keep the compact choice available even when a remote text index is down.
      return;
    }

    for (const { id } of matches) {
      const known = remaining.get(id);

      if (!known) continue;

      candidates.push(known);
      remaining.delete(id);

      if (candidates.length === limit) break;
    }
  }

  if (text.trim()) await addMatches(text);

  const followUp = text.length <= FOLLOW_UP_LENGTH
    && (!candidates.length || FOLLOW_UP.test(text.trim()));

  if (previousUserText && followUp && candidates.length < limit) {
    await addMatches(previousUserText.slice(-HISTORY_SEARCH_LENGTH));
  }

  return { candidates, remaining: [...remaining.values()] };
}

export function sameChannelTurn(message: InputMessage, fallbackChannel: string, text: string): boolean {
  const preferred = message.metadata?.preferredOutputChannel;

  return !message.guest
    && !message.attachments?.length
    && !message.metadata?.proactive
    && !FORWARDING.test(text)
    && message.channel === fallbackChannel
    && (!preferred || preferred === message.channel);
}

const FORWARDING = /\b(?:invi\w*|inoltr\w*|mand\w*|spedisc\w*|condivid\w*|telegram|email|mail|whatsapp|forward|send|share|post)\b/i;
const COMPOUND = /[,;:\n]|[?!.].|\b(?:e|ed|anche|poi|quindi|dopo|and|then|also)\b/i;

export function simpleRead(text: string): boolean {
  return !COMPOUND.test(text.trim());
}

export function localTimeReply(text: string, timeZone: string): string | undefined {
  const phrase = text.trim().toLowerCase().replace(/[?!.]$/, "");

  if (/^che (?:ore sono|ora è)$/.test(phrase)) {
    const time = new Date().toLocaleTimeString("it-IT", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });

    return "Sono le " + time + ".";
  }

  if (/^(?:che (?:giorno|data) è(?: oggi)?|qual è la data di oggi)$/.test(phrase)) {
    const date = new Date().toLocaleDateString("it-IT", { timeZone, dateStyle: "full" });

    return "Oggi è " + date + ".";
  }
}

export async function singleReadCapability(
  discovery: CapabilityCatalog,
  catalog: readonly CapabilityManifest[],
  text: string,
): Promise<string | undefined> {
  let selected: string | undefined;

  for (const { id, tags, execution } of catalog) {
    if (execution?.requiresApproval) continue;

    if (!tags?.includes("direct-read") || !tags.includes("direct")) continue;

    try {
      const capability = await discovery.get(id);

      if (capability?.canHandleReadOnly?.(text) !== true) continue;

      if (selected) return;

      selected = id;
    } catch {
      // A broken plugin cannot establish that the matching read is unambiguous.
      return;
    }
  }

  return selected;
}

const SUMMARY = /^(?:riassumi(?: brevemente| in (?:una frase|due righe|poche parole))?|summari[sz]e(?: briefly| in (?:one|a) sentence)?)\s*:\s*\S.{15,}$/isu;
const OTHER_TASK = /https?:\/\/|www\.|\b(?:poi|dopo|then|controll\w*|cerc\w*|apri|chiudi|spegni|accendi|esegui|verifica|analizza|confronta|check|open|run|search|compare|analy[sz]e)\b/i;

export function briefSummary(text: string): boolean {
  return text.length <= SUMMARY_LENGTH
    && SUMMARY.test(text.trim())
    && !OTHER_TASK.test(text);
}
