import { randomUUID } from "node:crypto";
import type {
  CapabilityCatalog,
  CapabilityFailure,
  CapabilityResult,
  CapabilityManifest,
  InputInterface,
  InputListener,
  Memory,
  MemoryEntry,
  System2,
} from "@plaios/core/domain";
import { agentTool } from "./agent-tool.js";
import { delegateLive } from "./delegate.js";
import { VoiceProvider, type RealtimeTool, type VoiceSettings } from "./provider.js";
import { rememberedCalls } from "./remembered-calls.js";
import { isProfile, type AudioProfile, type VoiceBridge } from "./session.js";
import { windowApps, windowTool } from "./window-tool.js";

export type { RealtimeTool } from "./provider.js";
export type { AudioProfile, VoiceBridge } from "./session.js";

export interface VoiceLiveInputOptions extends VoiceSettings {
  /** Supplied only by the host. A browser can select an audio origin, never an identity. */
  ownerId?: string;
  device?: string;
  room?: string;
  capabilityDiscovery?: CapabilityCatalog;
  memory?: Memory;
  system2?: Pick<System2, "processWithFunctions">;
}

interface Utterance {
  turn: number;
  text: string;
  context: string;
  ready: boolean;
  delegated: boolean;
  /** A result reached the caller, so nothing was cut off. */
  answered: boolean;
  blocked: Map<string, CapabilityFailure>;
  running: Map<string, Promise<CapabilityResult>>;
  abort: AbortController;
}

interface SessionOrigin {
  capabilities: ReadonlyMap<string, CapabilityManifest>;
  /** Titles of the apps the browser of this call can open in a window. */
  apps: readonly string[];
  /** That browser can also start an agent and show it. */
  agents: boolean;
  /** The end of the last calls, so this one can go on from there. */
  earlier: string;
  device?: string;
}

interface VoiceSession extends SessionOrigin {
  id: string;
  timer: NodeJS.Timeout;
  utterance?: Utterance;
  cancelledThrough: number;
  history: string;
  delegations: Set<string>;
}

const MEMORY_LIMIT = 20;
/** Memory counts every channel before it filters by one, so ask for many lines; only the last few are used. */
const CALL_LINES = 500;
const CONTEXT_LIMIT = 6_000;
const SESSION_LIFETIME = 60 * 60 * 1000;
/** The host's own sub-agents end with the request that started them, and a call ends one at every new sentence. */
const SUBAGENTS_ID = "plaios.subagents";
const INTERRUPTED = "(The last request was interrupted before it finished. Nothing was confirmed.)\n";

function routeName(value: string | undefined, field: string): string | undefined {
  const name = value?.trim();
  if (!name) return;

  if (name.length > 64 || /\p{C}/u.test(name)) {
    throw new Error(`Voice ${field} must be a short label without control characters`);
  }

  return name;
}

function failure(code: string, message: string): CapabilityFailure {
  return { success: false, error: { code, message, retryable: false } };
}

// Audio travels over WebRTC. The voice bridge accepts text and structured tool receipts only.
function containsMedia(value: unknown): boolean {
  if (typeof value === "string") return /data:(?:audio\/|video\/|image\/|application\/octet-stream)/i.test(value);

  if (!value || typeof value !== "object") return false;

  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Blob) return true;

  if ("type" in value && value.type === "Buffer" && "data" in value) return true;

  if ("mediaType" in value && typeof value.mediaType === "string" && /^(?:audio|video|image)\//i.test(value.mediaType)) {
    return true;
  }

  if ("localPath" in value && typeof value.localPath === "string" && /\.(?:png|jpe?g|webp|gif|mp4|wav|mp3|ogg)$/i.test(value.localPath)) {
    return true;
  }

  return Object.entries(value).some(([key, item]) =>
    (typeof item === "string" && /^(?:audio|image|video)?_?base64$/i.test(key)) || containsMedia(item),
  );
}

/** The browser owns WebRTC. The host owns session identity, tool routing and approval checks. */
export class VoiceLiveInput implements InputInterface {
  readonly channel = "voice-live" as const;
  private readonly provider: VoiceProvider;
  private readonly sessions = new Map<string, VoiceSession>();
  private readonly owner?: string;
  private readonly device?: string;
  private readonly room?: string;
  private lifetime = new AbortController();
  private resolveStopped?: () => void;

  constructor(private readonly options: VoiceLiveInputOptions = {}) {
    this.provider = new VoiceProvider(options);
    this.device = routeName(options.device, "device");
    this.room = routeName(options.room, "room");

    const owner = options.ownerId?.trim();
    const anonymous = /^(?:guest|anon|anonymous|unknown)$|^plaios-session:/i;

    if (owner && owner.length <= 96 && !/\p{C}/u.test(owner) && !anonymous.test(owner)) {
      this.owner = owner;
    }
  }

  async start(_listener: InputListener): Promise<void> {
    if (this.lifetime.signal.aborted) this.lifetime = new AbortController();

    await new Promise<void>((resolve) => { this.resolveStopped = resolve; });
  }

  async stop(): Promise<void> {
    this.lifetime.abort();

    for (const key of this.sessions.keys()) {
      await this.endSession(key);
    }

    this.resolveStopped?.();
    this.resolveStopped = undefined;
  }

  microfrontendData() {
    return {
      ...this.provider.describe(),
      personal: Boolean(this.owner),
      device: this.device,
      room: this.room,
      createSession: async (profile?: AudioProfile | null, apps?: readonly string[], agents?: boolean) => {
        const { sessionKey, clientSecret } = await this.createSession(profile, apps, agents);

        return { sessionKey, clientSecret };
      },
      connectLive: (sdp, profile?: AudioProfile | null, apps?: readonly string[], agents?: boolean) =>
        this.connectLive(sdp, profile, apps, agents),
      delegate: (key, turn, id) => this.delegate(key, turn, id),
      cancel: async (key, turn) => {
        const session = this.sessions.get(key);
        if (!session || !Number.isSafeInteger(turn) || turn < 1) return null;

        // A cancellation can reach the host before the corresponding transcript.
        session.cancelledThrough = Math.max(session.cancelledThrough, turn);
        if (session.utterance && session.utterance.turn <= turn) session.utterance.abort.abort();

        return null;
      },
      callTool: (key, turn, name, args) => this.callTool(key, turn, name, args),
      remember: async (key, role, text, turn) => {
        await this.remember(key, role, text, turn);

        return null;
      },
      endSession: async (key) => {
        await this.endSession(key);

        return null;
      },
    } satisfies VoiceBridge;
  }

  private async capabilities() {
    const capabilities = new Map<string, CapabilityManifest>();
    if (!this.owner || !this.options.capabilityDiscovery) return capabilities;

    for (const manifest of await this.options.capabilityDiscovery.discover({})) {
      capabilities.set(toolName(manifest, capabilities), manifest);
    }

    return capabilities;
  }

  async createSession(profile?: AudioProfile | null, apps?: readonly string[], agents?: boolean) {
    this.provider.validate("realtime");
    const prepared = await this.prepare(profile, apps, agents);
    const tools: RealtimeTool[] = Array.from(prepared.capabilities, ([name, manifest]) => ({
      type: "function",
      name,
      description: manifest.description,
      parameters: manifest.inputSchema,
    }));

    const pageTools = [
      ...(prepared.apps.length ? [windowTool(prepared.apps)] : []),
      ...(prepared.agents ? [agentTool] : []),
    ];
    for (const { name, description, inputSchema } of pageTools) {
      tools.push({ type: "function", name, description, parameters: inputSchema });
    }

    const clientSecret = await this.provider.createSession(tools, prepared.instructions, prepared.signal);

    return { clientSecret, sessionKey: this.open(prepared), tools };
  }

  private async connectLive(sdp: string, profile?: AudioProfile | null, apps?: readonly string[], agents?: boolean) {
    this.provider.validate("live", sdp);
    const prepared = await this.prepare(profile, apps, agents);
    const answer = await this.provider.connectLive(sdp, prepared.instructions, prepared.signal);

    return { sdp: answer, sessionKey: this.open(prepared) };
  }

  private async prepare(requested?: AudioProfile | null, titles?: readonly string[], canStartAgents?: boolean) {
    // An unset argument reaches the host as null, because the bridge speaks JSON.
    const profile = requested ?? undefined;
    if (profile !== undefined && !isProfile(profile)) {
      throw new Error("Unknown voice profile");
    }

    if (profile && this.device && this.device !== profile) {
      throw new Error("The voice device is pinned by the host");
    }

    const apps = this.owner ? windowApps(titles) : [];
    const agents = this.owner !== undefined && canStartAgents === true;
    const signal = this.lifetime.signal;
    signal.throwIfAborted();

    const [capabilities, memories, earlier] = await Promise.all([
      this.capabilities(),
      this.recallMemories(),
      this.recallCalls(),
    ]);
    signal.throwIfAborted();

    if (agents) {
      for (const [name, { id }] of capabilities) if (id === SUBAGENTS_ID) capabilities.delete(name);
    }

    return {
      signal,
      device: this.device ?? profile,
      capabilities,
      apps,
      agents,
      earlier,
      instructions: this.provider.prompt(Boolean(this.owner), { memories, earlier }, apps, agents),
    };
  }

  private open({ signal, device, capabilities, apps, agents, earlier }: SessionOrigin & { signal: AbortSignal }) {
    signal.throwIfAborted();

    // The local key is never part of a capability context, model input or memory entry.
    const sessionKey = randomUUID();
    const timer = setTimeout(() => void this.endSession(sessionKey), SESSION_LIFETIME);
    timer.unref();
    this.sessions.set(sessionKey, {
      id: `voice-live-${randomUUID()}`,
      device,
      capabilities,
      apps,
      agents,
      earlier,
      timer,
      cancelledThrough: 0,
      history: "",
      delegations: new Set(),
    });

    return sessionKey;
  }

  async endSession(key: string): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) return;

    this.sessions.delete(key);
    clearTimeout(session.timer);
    session.utterance?.abort.abort();
  }

  async remember(key: string, role: "user" | "assistant", text: string, turn: number): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) {
      throw new Error("Voice session expired");
    }

    if ((role !== "user" && role !== "assistant") || typeof text !== "string" ||
      !text.trim() || text.includes("\0") || text.length > 20_000 || containsMedia(text) ||
      !Number.isSafeInteger(turn) || turn < 1) {
      throw new Error("Invalid transcript");
    }

    if (!this.owner) return;

    if (role === "user") {
      if (turn <= session.cancelledThrough || turn <= (session.utterance?.turn ?? 0)) {
        throw new Error("Stale voice transcript");
      }

      const previous = session.utterance;
      if (previous?.delegated && !previous.answered) session.history += INTERRUPTED;

      previous?.abort.abort();
      session.utterance = {
        turn,
        text: text.trim(),
        context: session.history,
        ready: false,
        delegated: false,
        answered: false,
        blocked: new Map(),
        running: new Map(),
        abort: new AbortController(),
      };
    }

    await this.options.memory?.remember({
      id: `chat-${role}-${randomUUID()}`,
      kind: "working",
      content: text,
      createdAt: new Date(),
      userId: this.owner,
      sessionId: session.id,
      metadata: { namespace: "chat-history", role, channel: this.channel },
    });

    if (turn <= session.cancelledThrough || turn < (session.utterance?.turn ?? 0)) return;

    if (this.provider.live) {
      session.history = (session.history + role + ": " + text.trim() + "\n").slice(-CONTEXT_LIMIT);
    }

    if (role === "user" && session.utterance?.turn === turn) session.utterance.ready = true;
  }

  private async recallMemories(): Promise<string> {
    if (!this.options.memory || !this.owner) return "";

    const entries = await this.options.memory.recall({
      kinds: ["semantic", "episodic", "procedural"],
      userId: this.owner,
      limit: MEMORY_LIMIT,
      order: "newest",
    });
    if (entries.length === 0) return "";

    const lines = entries
      .filter((entry) => this.isUsable(entry))
      .map(({ content }) => `- ${typeof content === "string" ? content : JSON.stringify(content)}`);

    return lines.length ? `What you already know about the user:\n${lines.join("\n")}` : "";
  }

  private async recallCalls(): Promise<string> {
    if (!this.options.memory || !this.owner) return "";

    const entries = await this.options.memory.recall({
      kinds: ["working"],
      metadata: { namespace: "chat-history", channel: this.channel },
      userId: this.owner,
      limit: CALL_LINES,
      order: "newest",
      reinforce: false,
    });

    return rememberedCalls(entries.filter((entry) =>
      entry.metadata?.channel === this.channel && this.isUsable(entry)), Date.now());
  }

  private isUsable({ userId, metadata, content }: MemoryEntry): boolean {
    return (!userId || userId === this.owner) && !metadata?.guest && !metadata?.anonymous && !containsMedia(content);
  }

  private async delegate(key: string, turn: number, id: string) {
    const session = this.sessions.get(key);
    const utterance = session?.utterance;

    if (!this.provider.live || !session || !this.owner) {
      throw new Error("An identified GPT-Live session is required");
    }

    if (!utterance?.ready || utterance.turn !== turn || utterance.abort.signal.aborted) {
      throw new Error("A current voice transcript is required");
    }

    if (typeof id !== "string" || !id.trim() || id.length > 256 || session.delegations.has(id) || utterance.delegated) {
      throw new Error("Invalid or repeated voice request");
    }

    session.delegations.add(id);
    utterance.delegated = true;

    const result = await delegateLive({
      model: this.options.system2,
      language: this.provider.language,
      text: utterance.text,
      context: utterance.context,
      earlier: session.earlier,
      signal: utterance.abort.signal,
      capabilities: session.capabilities,
      apps: session.apps,
      agents: session.agents,
      execute: (name, args, signal) => this.execute(session, utterance, name, args, signal),
    });
    utterance.answered = !utterance.abort.signal.aborted;

    if (containsMedia(result.answer)) {
      return { ...result, answer: "The result contains media that cannot be read aloud." };
    }

    return result;
  }

  async callTool(key: string, turn: number, name: string, args: unknown): Promise<CapabilityResult> {
    const session = this.sessions.get(key);
    if (!session || !this.owner || this.provider.live) {
      return failure("VOICE_SESSION_REQUIRED", "Start a new Realtime session with an identified owner.");
    }

    const utterance = session.utterance;
    if (!utterance?.ready || utterance.turn !== turn || utterance.abort.signal.aborted) {
      return failure("VOICE_TRANSCRIPT_REQUIRED", "Wait for a current user transcript.");
    }

    return this.execute(session, utterance, name, args, utterance.abort.signal);
  }

  private async execute(
    session: VoiceSession,
    utterance: Utterance,
    name: string,
    args: unknown,
    signal: AbortSignal,
  ): Promise<CapabilityResult> {
    const manifest = session.capabilities.get(name);
    if (!manifest) return failure("unknown_tool", "Unknown voice tool.");

    if (containsMedia(args)) {
      return failure("VOICE_MEDIA_UNSUPPORTED", "Voice tools cannot accept media. Do not retry.");
    }

    // A parallel retry must see the previous approval decision before reaching the catalog.
    const { id } = manifest;
    const previous = utterance.running.get(id);
    const invoke = () => this.invoke(session, utterance, manifest, args, signal);
    const pending = previous ? previous.then(invoke) : invoke();
    utterance.running.set(id, pending);

    try {
      return await pending;
    } finally {
      if (utterance.running.get(id) === pending) utterance.running.delete(id);
    }
  }

  private async invoke(
    session: VoiceSession,
    utterance: Utterance,
    { id, name, version, permissions }: CapabilityManifest,
    args: unknown,
    signal: AbortSignal,
  ): Promise<CapabilityResult> {
    const denied = utterance.blocked.get(id);
    if (denied) return denied;

    try {
      const capability = await this.options.capabilityDiscovery?.get(id, version);
      if (!capability || capability.manifest.id !== id || capability.manifest.name !== name ||
          capability.manifest.version !== version) {
        return failure("unknown_tool", "Unknown voice tool.");
      }

      if (signal.aborted) {
        return failure("VOICE_TURN_EXPIRED", "This voice request is no longer active.");
      }

      const result = await capability.execute(args ?? {}, {
        runId: `${session.id}-${utterance.turn}`,
        callId: `call-${randomUUID()}`,
        sessionId: session.id,
        userId: this.owner,
        startedAt: new Date(),
        signal,
        metadata: {
          channel: this.channel,
          originalText: utterance.text,
          guest: false,
          ...(session.device ? { device: session.device } : {}),
          ...(this.room ? { room: this.room } : {}),
        },
      });

      if (signal.aborted) {
        return failure("VOICE_TURN_EXPIRED", "This voice request is no longer active.");
      }

      if (containsMedia(result)) {
        return failure("VOICE_MEDIA_UNSUPPORTED", "Voice tools cannot return media. Do not retry.");
      }

      if (!result.success && result.error.code.startsWith("APPROVAL_")) {
        utterance.blocked.set(id, result);

        return result;
      }

      if (permissions?.includes("display.present") && (!result.success || !confirmed(result.data))) {
        const unconfirmed = result.success
          ? failure("DISPLAY_UNCONFIRMED", "The screen did not confirm delivery. Do not retry.")
          : result;
        utterance.blocked.set(id, unconfirmed);

        return unconfirmed;
      }

      return result;
    } catch {
      return failure("tool_failed", "The voice tool could not complete its request.");
    }
  }
}

function confirmed(data: unknown): boolean {
  return Boolean(data && typeof data === "object" && "delivered" in data && data.delivered === true);
}

// Realtime tool names must match ^[a-zA-Z0-9_-]{1,64}$ and be unique.
export function toolName(manifest: CapabilityManifest, taken: ReadonlyMap<string, unknown>): string {
  const base = (manifest.name || manifest.id).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60) || "tool";
  let name = base;
  for (let index = 2; taken.has(name); index += 1) name = `${base}_${index}`;
  return name;
}
