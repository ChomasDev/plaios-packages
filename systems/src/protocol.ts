import type { InputMessage, Memory, MemoryEntry } from "@plaios/core/domain";

export interface ProtocolDefinition {
  trigger: string;
  instruction: string;
  expansion: string;
  url?: string;
  device?: string;
}

export type ProtocolMemory = Partial<Pick<Memory, "remember" | "recall">>;

export function protocolUserId({ userId, guest, metadata }: Pick<InputMessage, "userId" | "guest" | "metadata">) {
  if (guest || metadata?.guest || metadata?.anonymous) return;

  if (typeof userId !== "string" || !userId || userId.trim() !== userId || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(userId)) return;

  if (/^(?:guest|anon|anonymous|unknown)$|^plaios-session:/i.test(userId)) return;

  return userId;
}

function protocolId(userId: string, trigger: string) {
  return `protocol:${encodeURIComponent(userId)}:${slug(trigger)}`;
}

export function parseProtocolRemember(text: string): ProtocolDefinition | undefined {
  const trimmed = text.trim();
  const quoted = trimmed.match(
    /(?:ricorda(?:\s+che)?|remember(?:\s+that)?)\s+(?:quando\s+(?:ti\s+)?dico|when\s+i\s+say)\s+["“«](.+?)["”»]\s+(?:devi(?:\s+fare)?|fai|do|you\s+(?:should|must)|to)\s+(.+)/is,
  );
  if (quoted?.[1] && quoted[2]) return defineProtocol(quoted[1], quoted[2]);
  const unquoted = trimmed.match(
    /(?:ricorda(?:\s+che)?|remember(?:\s+that)?)\s+(?:quando\s+(?:ti\s+)?dico|when\s+i\s+say)\s+(.+?)\s+(?:devi(?:\s+fare)?|fai|do|you\s+(?:should|must))\s+(.+)/is,
  );
  if (unquoted?.[1] && unquoted[2]) return defineProtocol(unquoted[1], unquoted[2]);
  return undefined;
}

function defineProtocol(trigger: string, instruction: string): ProtocolDefinition {
  const cleanTrigger = stripQuotes(trigger);
  const cleanInstruction = instruction.trim().replace(/[.]+\s*$/, "");
  const url = extractUrl(cleanInstruction);
  const device = /\b(mac|macos|pc|computer)\b/i.test(cleanInstruction) ? "mac" : undefined;
  return {
    trigger: cleanTrigger,
    instruction: cleanInstruction,
    expansion: expandProtocolInstruction(cleanInstruction),
    ...(url ? { url } : {}),
    ...(device ? { device } : {}),
  };
}

function expandProtocolInstruction(instruction: string): string {
  const url = extractUrl(instruction);
  if (!url) return instruction.trim();
  const onMac = /\b(mac|macos|pc|computer)\b/i.test(instruction);
  return onMac ? `Apri ${url} sul Mac` : `Apri ${url}`;
}

export function extractUrl(text: string): string | undefined {
  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  return match?.[0]?.replace(/[),.;]+$/, "");
}

export function isRemoteInstruction(text: string): boolean {
  return Boolean(extractUrl(text))
    || /\b(safari|chrome|screenshot|osascript|ssh|volume|schermo)\b/i.test(text)
    || /\b(sul|sulla|sullo|on)\s+(the\s+)?(mac|macos|computer|pc)\b/i.test(text)
    || /\b(lock|blocca)\s+(the\s+)?(screen|schermo)\b/i.test(text);
}

function matchProtocolTrigger(utterance: string, trigger: string): boolean {
  const spoken = normalizePhrase(utterance);
  const expected = normalizePhrase(trigger);
  if (!spoken || !expected) return false;
  if (spoken === expected || spoken.includes(expected) || expected.includes(spoken)) return true;
  const spokenTokens = spoken.split(" ");
  const expectedTokens = expected.split(" ");
  if (expectedTokens.length === 0 || spokenTokens.length > expectedTokens.length + 4) return false;
  return expectedTokens.every((token) =>
    spokenTokens.some((candidate) => candidate === token || levenshtein(candidate, token) <= 2));
}

export function protocolConfirmation(protocol: ProtocolDefinition): string {
  return protocol.url
    ? `Ok, quando dici "${protocol.trigger}" apro ${protocol.url}${protocol.device === "mac" ? " sul Mac" : ""}.`
    : `Ok, quando dici "${protocol.trigger}" eseguo: ${protocol.expansion}.`;
}

export async function saveProtocol(
  memory: ProtocolMemory | undefined,
  userId: string | undefined,
  protocol: ProtocolDefinition,
): Promise<boolean> {
  const owner = protocolUserId({ userId });
  if (!owner || !memory?.remember || !protocol.trigger.trim()) return false;

  const metadata = {
    namespace: "protocol",
    trigger: protocol.trigger,
    expansion: protocol.expansion,
    instruction: protocol.instruction,
    ...(protocol.url ? { url: protocol.url } : {}),
    ...(protocol.device ? { device: protocol.device } : {}),
  };

  await memory.remember({
    id: protocolId(owner, protocol.trigger),
    userId: owner,
    kind: "procedural",
    content: `When the user says "${protocol.trigger}", ${protocol.expansion}`,
    createdAt: new Date(),
    metadata: {
      ...metadata,
      entities: [{ type: "protocol", name: protocol.trigger, data: metadata }],
    },
  });

  return true;
}

export async function findMatchingProtocol(
  memory: ProtocolMemory | undefined,
  userId: string | undefined,
  utterance: string,
): Promise<ProtocolDefinition | undefined> {
  const owner = protocolUserId({ userId });
  if (!owner || !memory?.recall || !utterance.trim()) return;

  const entries = await memory.recall({
    text: utterance,
    userId: owner,
    kinds: ["procedural"],
    limit: 20,
    metadata: { namespace: "protocol" },
  });

  let best: ProtocolDefinition | undefined;
  let priority = -1;
  for (const entry of entries) {
    if (entry.kind !== "procedural" || protocolUserId(entry) !== owner) continue;

    const protocol = fromEntry(entry);
    if (!protocol || !matchProtocolTrigger(utterance, protocol.trigger)) continue;

    // Prefer exact phrases and never let a stale, unscoped ID shadow its replacement.
    const exact = normalizePhrase(protocol.trigger) === normalizePhrase(utterance);
    const current = entry.id === protocolId(owner, protocol.trigger);
    const rank = (exact ? 2 : 0) + (current ? 1 : 0);
    if (rank <= priority) continue;

    best = protocol;
    priority = rank;
  }

  return best;
}

function fromEntry(entry: MemoryEntry): ProtocolDefinition | undefined {
  const metadata = entry.metadata ?? {};
  if (metadata.namespace !== "protocol" && metadata.graphNodeType !== "protocol") return;

  const content = isRecord(entry.content) ? entry.content : {};
  const trigger = stringValue(metadata.trigger)
    ?? stringValue(content.trigger)
    ?? stringValue(content.label);
  const instruction = stringValue(metadata.expansion)
    ?? stringValue(metadata.instruction)
    ?? stringValue(content.expansion)
    ?? stringValue(content.instruction)
    ?? (typeof entry.content === "string" ? entry.content : undefined);

  if (!trigger || !instruction) return;

  return defineProtocol(trigger, instruction);
}

function stripQuotes(value: string): string {
  return value.trim().replace(/^["“«]+|["”»]+$/g, "").trim();
}

function slug(value: string): string {
  return normalizePhrase(value).replace(/\s+/g, "-") || "unnamed";
}

function normalizePhrase(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function levenshtein(left: string, right: string): number {
  if (left === right) return 0;
  if (Math.abs(left.length - right.length) > 2) return 3;
  const rows = left.length + 1;
  const cols = right.length + 1;
  const grid = Array.from({ length: rows }, (_, row) => {
    const line = new Array<number>(cols);
    line[0] = row;
    return line;
  });
  for (let col = 0; col < cols; col += 1) grid[0]![col] = col;
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      grid[row]![col] = Math.min(
        grid[row - 1]![col]! + 1,
        grid[row]![col - 1]! + 1,
        grid[row - 1]![col - 1]! + cost,
      );
    }
  }
  return grid[left.length]![right.length]!;
}
