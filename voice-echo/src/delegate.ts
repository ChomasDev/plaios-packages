import { randomUUID } from "node:crypto";
import type {
  AIExecutableFunctionDefinition,
  AIFunctionExecutionContext,
  CapabilityCatalog,
  CapabilityFailure,
  CapabilityManifest,
  CapabilityResult,
  System2,
} from "@plaios/core/domain";
import { RESPONSE_STYLE } from "@plaios/voice-profile/profile";

const MAX_STEPS = 12;
/** Short pieces are spoken sooner, but one-word pieces sound broken. */
const MIN_PIECE_CHARACTERS = 40;

const OWNER_ONLY = {
  success: false,
  error: {
    code: "OWNER_ONLY",
    message: "Only the owner, recognised by voice, may use this device.",
  },
} as const;

export interface DelegateRequest {
  system2: Pick<System2, "processWithFunctions">;
  discovery: CapabilityCatalog;
  /** Capability ids this speaker may use; "*" allows all. */
  allowed: readonly string[];
  /** Home Assistant domains this speaker may not touch, such as "lock". */
  blockedDomains: readonly string[];
  text: string;
  conversation: string;
  language: string;
  /** Present only after the local speaker check and host identity check both pass. */
  ownerId?: string;
  device?: string;
  room?: string;
  sessionId: string;
  signal: AbortSignal;
  /** Receives the answer sentence by sentence. */
  onText(text: string): void;
}

interface Turn {
  runId: string;
  signal: AbortSignal;
  blocked?: CapabilityFailure;
}

export function isDisplay(manifest: CapabilityManifest): boolean {
  return manifest.permissions?.includes("display.present") ?? false;
}

/** The model only sees the tools this speaker may use. All execution goes through the host catalog. */
export async function runDelegate(request: DelegateRequest): Promise<void> {
  request.signal.throwIfAborted();

  const lifetime = new AbortController();
  const turn: Turn = {
    runId: `voice-echo-${randomUUID()}`,
    signal: AbortSignal.any([request.signal, lifetime.signal]),
  };

  try {
    const manifests = request.allowed.length ? await request.discovery.discover({}) : [];
    turn.signal.throwIfAborted();

    const functions = manifests
      .filter(({ id }) => request.allowed.includes("*") || request.allowed.includes(id))
      .filter((manifest) => request.ownerId || !isDisplay(manifest))
      .map((manifest) => toFunction(manifest, turn, request));

    const result = await request.system2.processWithFunctions(prompt(request), functions, {
      stream: true,
      instructions: instructions(request),
      signal: turn.signal,
      maxSteps: MAX_STEPS,
    });

    turn.signal.throwIfAborted();

    if (result.type === "text") {
      if (!turn.blocked) request.onText(result.text);
    } else {
      for await (const sentence of sentences(result.stream)) {
        turn.signal.throwIfAborted();

        if (!turn.blocked) request.onText(sentence);
      }
    }

    turn.signal.throwIfAborted();

    if (turn.blocked) request.onText(turn.blocked.error.message);
  } finally {
    lifetime.abort();
  }
}

function toFunction(
  manifest: CapabilityManifest,
  turn: Turn,
  request: DelegateRequest,
): AIExecutableFunctionDefinition {
  // A parallel retry must see the first call's approval decision before it reaches the host.
  let previous: Promise<unknown> = Promise.resolve();

  return {
    name: manifest.name,
    description: manifest.description,
    inputSchema: manifest.inputSchema,
    strict: true,
    execute: (args, context) => {
      previous = previous.then(() => invoke(manifest, turn, request, args, context));

      return previous;
    },
  };
}

async function invoke(
  manifest: CapabilityManifest,
  turn: Turn,
  request: DelegateRequest,
  args: unknown,
  context: AIFunctionExecutionContext,
): Promise<CapabilityResult> {
  const signal = context.signal ? AbortSignal.any([turn.signal, context.signal]) : turn.signal;
  signal.throwIfAborted();

  if (turn.blocked) return turn.blocked;

  if (namesBlockedEntity(args, request.blockedDomains)) return OWNER_ONLY;

  const capability = await request.discovery.get(manifest.id, manifest.version);
  signal.throwIfAborted();

  if (!capability || capability.manifest.id !== manifest.id || capability.manifest.name !== manifest.name) {
    return { success: false, error: { code: "UNAVAILABLE", message: "Tool unavailable." } };
  }

  const { ownerId, device, room } = request;

  if (!ownerId && isDisplay(capability.manifest)) return OWNER_ONLY;

  const result = await capability.execute(args, {
    runId: turn.runId,
    callId: context.callId,
    sessionId: request.sessionId,
    ...(ownerId ? { userId: ownerId } : {}),
    startedAt: new Date(),
    signal,
    metadata: {
      channel: "voice-echo",
      originalText: request.text,
      guest: !ownerId,
      ...(ownerId && device ? { device } : {}),
      ...(ownerId && room ? { room } : {}),
    },
  });

  signal.throwIfAborted();

  if (!result.success && result.error.code.startsWith("APPROVAL_")) {
    const pending = ownerId && result.error.code === "APPROVAL_REQUIRED";

    turn.blocked = blocked(pending ? "APPROVAL_REQUIRED" : "APPROVAL_DENIED", request.language);
  } else if (isDisplay(manifest) && (!result.success || !confirmed(result.data))) {
    turn.blocked = blocked("DISPLAY_UNCONFIRMED", request.language);
  }

  return turn.blocked ?? result;
}

function confirmed(data: unknown): boolean {
  return Boolean(data && typeof data === "object" && "delivered" in data && data.delivered === true);
}

function blocked(code: "APPROVAL_REQUIRED" | "APPROVAL_DENIED" | "DISPLAY_UNCONFIRMED", language: string): CapabilityFailure {
  const messages = {
    APPROVAL_REQUIRED: ["Serve la tua approvazione in Main. Poi ripeti la richiesta.", "Approve in Main, then repeat your request."],
    APPROVAL_DENIED: ["Questa azione non è autorizzata.", "This action was not authorized."],
    DISPLAY_UNCONFIRMED: ["Non ho ricevuto conferma dallo schermo.", "The screen did not confirm delivery."],
  };

  return { success: false, error: { code, message: messages[code][language === "it" ? 0 : 1]!, retryable: false } };
}

/** Finds entity ids such as "lock.front_door" anywhere in the arguments. */
function namesBlockedEntity(arguments_: unknown, blockedDomains: readonly string[]): boolean {
  const ids = JSON.stringify(arguments_ ?? null).toLowerCase().match(/[a-z_]+(?=\.[a-z0-9_])/g) ?? [];

  return ids.some((domain) => blockedDomains.includes(domain));
}

function instructions(request: DelegateRequest): string {
  return [
    "You carry out requests people speak to a voice assistant at home. A voice model reads your answer aloud.",
    `Answer in the language with ISO code "${request.language}". Start with the result. No markdown, links or internal ids.`,
    RESPONSE_STYLE,
    "Leave jokes and vocal reactions to the speaker. For a home command report the confirmed result in one short sentence. If only part worked, name what failed.",
    "The request is a speech transcript: correct obvious mishearings from context. If it is still unclear, ask one short question instead of acting.",
    "Never say something was done unless a tool confirmed it.",
    "When approval is required, ask the speaker to review it in Main and repeat the request. Never retry a pending or denied action.",
    "Use a screen tool only for an explicitly requested visual. Supply content alone, keep the primary answer spoken and never retry an unconfirmed presentation.",
    request.ownerId
      ? "The speaker was recognised as the owner. Before anything that cannot be undone, or that writes to other people, say exactly what you are about to do and ask them to confirm it in a whole sentence (a bare yes is too short to recognise the voice), unless they just confirmed it."
      : "The speaker was NOT recognised as the owner. You only have the tools guests may use, and you know nothing personal about the owner. If the request needs anything else, say you can only do that when you recognise the owner's voice, and that a longer sentence helps.",
  ].join("\n");
}

function prompt(request: DelegateRequest): string {
  return [
    request.conversation ? `Conversation so far, for context only:\n${request.conversation}` : "",
    `Request to carry out now:\n${request.text}`,
  ].filter(Boolean).join("\n\n");
}

export async function* sentences(stream: AsyncIterable<string>): AsyncGenerator<string> {
  let pending = "";

  for await (const delta of stream) {
    pending += delta;
    const end = pending.slice(MIN_PIECE_CHARACTERS).search(/[.!?…]\s+\S/);

    if (end < 0) continue;

    const cut = MIN_PIECE_CHARACTERS + end + 1;
    yield pending.slice(0, cut).trim();
    pending = pending.slice(cut);
  }

  if (pending.trim()) yield pending.trim();
}
