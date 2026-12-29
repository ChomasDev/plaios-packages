import type {
  Capability,
  CapabilityDiscovery,
  CapabilityDiscoveryQuery,
  CapabilityManifest,
} from "@plaios/core";

export interface DiscoveryMicrofrontendData {
  capabilityCount: number;
  versionCount: number;
  capabilities: CapabilityManifest[];
  search: (query: CapabilityDiscoveryQuery) => Promise<readonly CapabilityManifest[]>;
}

interface Entry {
  capability: Capability;
  tags: Set<string>;
  weights: Map<string, number>;
}

export class InMemoryCapabilityDiscovery implements CapabilityDiscovery {
  private readonly capabilities = new Map<string, Entry[]>();

  async register(capability: Capability): Promise<void> {
    const { id, version } = capability.manifest;
    const versions = this.capabilities.get(id) ?? [];
    const index = versions.findIndex((entry) => entry.capability.manifest.version === version);
    const entry = indexCapability(capability);

    if (index >= 0) versions[index] = entry;
    else versions.push(entry);

    this.capabilities.set(id, versions);
  }

  async get(id: string, version?: string): Promise<Capability | undefined> {
    const versions = this.capabilities.get(id);

    if (!version) return versions?.at(-1)?.capability;

    return versions?.find((entry) => entry.capability.manifest.version === version)?.capability;
  }

  async discover(query: CapabilityDiscoveryQuery = {}): Promise<readonly CapabilityManifest[]> {
    const tags = query.tags?.map(normalize).filter(Boolean) ?? [];
    const terms = searchTerms(query.text ?? "");
    const limit = Math.max(0, query.limit ?? Infinity);

    if (!limit || (query.text?.trim() && terms.size === 0)) return [];

    const matches: { manifest: CapabilityManifest; score: number }[] = [];

    for (const versions of this.capabilities.values()) {
      const current = versions.at(-1)!;

      if (!tags.every((tag) => current.tags.has(tag))) continue;

      let score = 0;
      for (const term of terms) score += current.weights.get(term) ?? 0;

      if (terms.size && !score) continue;

      matches.push({ manifest: current.capability.manifest, score });

      if (!terms.size && matches.length >= limit) break;
    }

    if (terms.size) matches.sort((a, b) => b.score - a.score);

    return matches.slice(0, limit).map(({ manifest }) => manifest);
  }

  microfrontendData(): DiscoveryMicrofrontendData {
    const versions = [...this.capabilities.values()];

    return {
      capabilityCount: versions.length,
      versionCount: versions.reduce((total, entries) => total + entries.length, 0),
      capabilities: versions.map((entries) => entries.at(-1)!.capability.manifest),
      search: (query) => this.discover(query),
    };
  }
}

// Index once. Large JSON schemas and repeated words should not give a tool extra weight.
function indexCapability(capability: Capability): Entry {
  const { manifest } = capability;
  const tags = new Set(manifest.tags?.map(normalize));
  const weights = new Map<string, number>();
  const properties = manifest.inputSchema.properties;

  function add(text: string, weight: number) {
    for (const term of searchTerms(text)) {
      weights.set(term, Math.max(weights.get(term) ?? 0, weight));
    }
  }

  add([manifest.id, manifest.name, ...tags].join(" "), 6);
  add(manifest.examples?.map(({ request }) => request).join(" ") ?? "", 4);
  add(manifest.description, 2);

  if (properties && typeof properties === "object") {
    for (const [name, field] of Object.entries(properties)) {
      add(name, 1);

      if (Array.isArray(field?.enum)) {
        add(field.enum.filter((value: unknown) => typeof value === "string").join(" "), 1);
      }
    }
  }

  return { capability, tags, weights };
}

function normalize(text: string) {
  return text.trim().toLowerCase();
}

// Small bilingual vocabulary for frequent requests. Tag filters remain literal.
const synonyms = [
  "light lights lamp lamps luce luci lampada lampade",
  "home casa domotica",
  "list lists lista liste elenco elenchi",
  "shopping spesa",
  "task tasks todo compito compiti",
  "reminder reminders promemoria ricordami",
  "weather meteo forecast forecasts previsioni",
  "calendar calendario",
  "email emails mail posta inbox",
  "search find cerca ricerca ricerche trova",
  "news notizie notizia novita",
  "project projects progetto progetti",
  "contact contacts contatto contatti rubrica",
  "screen screenshot schermo schermata",
  "memory memories memoria ricordi",
  "message messages messaggio messaggi",
  "photo photos image images foto immagine immagini",
  "attachment attachments allegato allegati",
  "file files document documents documento documenti",
  "computer pc",
].map((group) => group.split(" "));

const aliases = new Map(synonyms.flatMap((group) => group.map((term) => [term, group[0]!] as const)));
const stopWords = new Set([
  "a about and are can could do does from how i is know me my on please should tell the that this",
  "what when where which who why with would you",
  "al alla che chi come con cosa da dei del della delle di dimmi dove e gli i il in la le lo mi",
  "mia mio per perche potresti puoi sei sono su un una uno",
].join(" ").split(" "));

function searchTerms(text: string): Set<string> {
  const folded = normalize(text).normalize("NFD").replace(/\p{M}+/gu, "");
  const tokens = folded.match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = new Set<string>();

  for (const token of tokens) {
    if (!stopWords.has(token)) terms.add(aliases.get(token) ?? token);
  }

  return terms;
}
