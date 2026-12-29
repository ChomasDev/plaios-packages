import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityManifest,
  CapabilityResult,
  InputInterface,
  InputListener,
  OutputContent,
  OutputInterface,
} from "@plaios/core/domain";
import { WebSocket, WebSocketServer } from "ws";

export interface DesktopAdapterOptions {
  hostname?: string;
  port?: number;
  /** Pairing token the Mac app must send. Unset: a random one per boot, shown on the page. */
  token?: string;
  /** Public URL the app should dial, e.g. wss://plaios.example.com/desktop. Defaults to ws://hostname:port. */
  publicUrl?: string;
  /** From the host. A paired Mac never supplies the owner or display routing fields. */
  ownerId?: string;
  userId?: string;
  device?: string;
  room?: string;
}

export type MacAction = "shell" | "applescript" | "open" | "screen" | "click" | "type";

export interface ControlMacInput {
  action: MacAction;
  value: string | null;
  x: number | null;
  y: number | null;
}

interface Client {
  socket: WebSocket;
  device: string;
  connectedAt: Date;
}

interface Turn {
  client: Client;
  id: string;
}

type ClientMessage =
  | { type: "auth"; token: string; device?: string }
  | { type: "message"; id?: string; sessionId?: string; text: string; voice?: boolean }
  | { type: "result"; callId: string; ok: boolean; data?: unknown; error?: string };

const ACTIONS: readonly MacAction[] = ["shell", "applescript", "open", "screen", "click", "type"];
const AUTH_TIMEOUT_MS = 5_000;
const EXEC_TIMEOUT_MS = 180_000;

/** One instance is the input, the output and the `control_mac` capability: the Mac app is all three. */
export class DesktopAdapter implements InputInterface, OutputInterface, Capability<ControlMacInput> {
  readonly channel = "desktop" as const;
  readonly description =
    "The PLAIOS Desktop app on the user's Mac (floating voice and text panel). Use it when the user wrote from the Mac app or asks to be told on the Mac.";
  readonly instructions =
    "Mac desktop panel: concise answers, light markdown (bold, short lists, inline code). When you ran commands on the Mac, say in one line what you did.";
  readonly manifest: CapabilityManifest = {
    id: "desktop.control_mac",
    name: "control_mac",
    description:
      "Run commands and control apps on the user's Mac through the PLAIOS Desktop app: shell commands, AppleScript, opening apps or URLs, reading the screen and clicking or typing. Use it when the user asks to do something on their computer.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["action", "value", "x", "y"],
      properties: {
        action: {
          type: "string",
          enum: [...ACTIONS],
          description:
            "shell: run value in zsh. applescript: run value with osascript (control apps, e.g. 'tell application \"Music\" to play'). open: open value, an app name or URL. screen: read the visible text of the main screen with its x,y points. click: left click at x,y. type: type value as keystrokes.",
        },
        value: { type: ["string", "null"], description: "The command, script, app, URL or text. null for screen and click." },
        x: { type: ["number", "null"], description: "Screen x in points for click, from a screen result. null otherwise." },
        y: { type: ["number", "null"], description: "Screen y in points for click, from a screen result. null otherwise." },
      },
    },
    tags: ["mac", "macos", "computer", "desktop", "shell", "terminal", "cli", "applescript", "app", "screen", "click", "computer use", "apri", "esegui", "comando"],
    execution: { timeoutMs: EXEC_TIMEOUT_MS + 5_000 },
    examples: [
      { request: "open Spotify on my Mac", arguments: { action: "open", value: "Spotify", x: null, y: null } },
      { request: "how much disk space is left?", arguments: { action: "shell", value: "df -h /", x: null, y: null } },
    ],
  };

  private readonly hostname: string;
  private readonly port: number;
  private readonly token: string;
  private readonly tokenGenerated: boolean;
  private readonly owner?: string;
  private readonly device: string;
  private readonly room?: string;
  private readonly turns = new AsyncLocalStorage<Turn>();
  private readonly clients = new Set<Client>();
  private readonly pending = new Map<string, { client: Client; resolve: (result: CapabilityResult) => void; timer: NodeJS.Timeout }>();
  private lastActive?: Client;
  private server?: Server;
  private sockets?: WebSocketServer;
  private resolveStopped?: () => void;

  constructor(private readonly options: DesktopAdapterOptions = {}) {
    this.hostname = options.hostname ?? "127.0.0.1";
    this.port = options.port ?? 4777;
    this.owner = options.ownerId?.trim() || options.userId?.trim() || undefined;
    this.device = routeName(options.device, "device") ?? "mac";
    this.room = routeName(options.room, "room");
    this.tokenGenerated = !options.token;
    // shortcut: a generated token changes on every reload, set `token` to pair once for good.
    this.token = options.token || randomBytes(24).toString("base64url");
  }

  get url(): string {
    const port = (this.server?.address() as { port?: number } | null)?.port ?? this.port;
    return this.options.publicUrl || `ws://${this.hostname === "0.0.0.0" ? "127.0.0.1" : this.hostname}:${port}`;
  }

  microfrontendData() {
    return {
      listening: Boolean(this.server?.listening),
      url: this.url,
      token: this.token,
      tokenGenerated: this.tokenGenerated,
      pairLink: `plaios://pair?url=${encodeURIComponent(this.url)}&token=${encodeURIComponent(this.token)}`,
      devices: [...this.clients].map(({ device, connectedAt }) => ({ device, connectedAt: connectedAt.toISOString() })),
    };
  }

  async start(listener: InputListener): Promise<void> {
    if (this.server) throw new Error("DesktopAdapter is already running");
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "ok", service: "plaios-desktop" }));
    });
    this.server = server;
    this.sockets = new WebSocketServer({ server, maxPayload: 1_048_576 });
    this.sockets.on("connection", (socket) => this.accept(socket, listener));
    const stopped = new Promise<void>((resolve) => { this.resolveStopped = resolve; });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.port, this.hostname, () => resolve());
    });
    console.info(`[desktop] listening on ${this.url}`);
    await stopped;
  }

  async stop(): Promise<void> {
    for (const [callId, call] of this.pending) {
      clearTimeout(call.timer);
      call.resolve(failure("desktop_stopped", "PLAIOS is reloading"));
      this.pending.delete(callId);
    }
    for (const client of this.clients) client.socket.close(1001, "PLAIOS is reloading");
    this.clients.clear();
    this.sockets?.close();
    const server = this.server;
    this.server = undefined;
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    this.resolveStopped?.();
  }

  async write(content: OutputContent): Promise<void> {
    const turn = this.turns.getStore();
    if (!turn) {
      // Another input routed its answer here: show it as a notification on every paired Mac.
      const text = typeof content === "string" ? content : await collect(content);
      for (const client of this.clients) send(client.socket, { type: "notify", text });
      return;
    }
    if (typeof content === "string") {
      send(turn.client.socket, { type: "delta", id: turn.id, text: content });
    } else {
      for await (const chunk of content) send(turn.client.socket, { type: "delta", id: turn.id, text: chunk });
    }
  }

  async execute(input: ControlMacInput, context: CapabilityExecutionContext): Promise<CapabilityResult> {
    if (!ACTIONS.includes(input.action)) return failure("invalid_action", `action must be one of ${ACTIONS.join(", ")}`);
    const needsValue = input.action !== "screen" && input.action !== "click";
    if (needsValue && !input.value) return failure("missing_value", `${input.action} needs a value`);
    if (input.action === "click" && (typeof input.x !== "number" || typeof input.y !== "number")) {
      return failure("missing_point", "click needs x and y from a screen result");
    }
    const client = this.turns.getStore()?.client ?? this.lastActive ?? [...this.clients].at(-1);
    if (!client || client.socket.readyState !== WebSocket.OPEN) {
      return failure("mac_offline", "The PLAIOS Desktop app is not connected. Ask the user to open it on their Mac.", true);
    }
    const callId = randomUUID();
    return new Promise<CapabilityResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(callId);
        resolve(failure("mac_timeout", "The Mac did not answer in time (the user may not have approved it).", true));
      }, EXEC_TIMEOUT_MS);
      this.pending.set(callId, { client, resolve, timer });
      context.signal?.addEventListener("abort", () => this.settle(callId, failure("cancelled", "The turn was cancelled")), { once: true });
      send(client.socket, { type: "exec", callId, action: input.action, value: input.value, x: input.x, y: input.y });
    });
  }

  uiComponents() {
    return [];
  }

  docs(): string {
    return [
      "# control_mac",
      "Runs on the user's own Mac through the PLAIOS Desktop app. The user may be asked to approve each call, so a call can be denied: then say so and do not retry.",
      "- Prefer `open` and `applescript` to control apps, `shell` for files, git, builds and system info.",
      "- Computer use: call `screen` first, it returns the visible text with x,y points; then `click` at a point and `type` text. Call `screen` again to check the result.",
      "- Shell output is cut at 20 000 characters. Do not run interactive commands (vim, top) or commands that never exit.",
      "- Never run destructive commands (rm -rf, sudo, disk changes) unless the user explicitly asked for exactly that.",
    ].join("\n");
  }

  private accept(socket: WebSocket, listener: InputListener): void {
    let client: Client | undefined;
    const authTimer = setTimeout(() => socket.close(4401, "auth timeout"), AUTH_TIMEOUT_MS);
    socket.on("message", (raw) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return send(socket, { type: "error", message: "invalid JSON" });
      }
      if (!client) {
        if (message.type !== "auth" || typeof message.token !== "string" || !sameSecret(message.token, this.token)) {
          clearTimeout(authTimer);
          return socket.close(4401, "invalid token");
        }
        clearTimeout(authTimer);
        client = { socket, device: String(message.device ?? "Mac").slice(0, 80), connectedAt: new Date() };
        this.clients.add(client);
        this.lastActive = client;
        return send(socket, { type: "ready", userId: this.owner ?? null });
      }
      if (message.type === "message" && typeof message.text === "string" && message.text.trim()) {
        this.lastActive = client;
        void this.receive(client, message, listener);
      } else if (message.type === "result" && typeof message.callId === "string") {
        const call = this.pending.get(message.callId);
        if (call?.client !== client) return;
        this.settle(message.callId, message.ok
          ? { success: true, data: message.data ?? null }
          : failure("mac_error", String(message.error ?? "The command failed on the Mac")));
      }
    });
    socket.on("close", () => {
      clearTimeout(authTimer);
      if (!client) return;
      this.clients.delete(client);
      if (this.lastActive === client) this.lastActive = undefined;
      for (const [callId, call] of this.pending) {
        if (call.client === client) this.settle(callId, failure("mac_offline", "The Mac app disconnected", true));
      }
    });
  }

  private async receive(client: Client, message: Extract<ClientMessage, { type: "message" }>, listener: InputListener): Promise<void> {
    const id = typeof message.id === "string" ? message.id.slice(0, 80) : randomUUID();
    const sessionId = `desktop:${typeof message.sessionId === "string" ? message.sessionId.slice(0, 80) : client.device}`;
    const text = message.text.slice(0, 20_000);

    await this.turns.run({ client, id }, async () => {
      try {
        await listener({
          id,
          channel: this.channel,
          sessionId,
          userId: this.owner,
          text,
          createdAt: new Date(),
          metadata: {
            preferredOutputChannel: this.channel,
            voice: message.voice === true,
            originalText: text,
            device: this.device,
            deviceName: client.device,
            ...(this.room ? { room: this.room } : {}),
          },
        });
      } catch (error) {
        send(client.socket, { type: "error", id, message: error instanceof Error ? error.message : String(error) });
      } finally {
        // Sent even when the answer went to another output, so the app never waits forever.
        send(client.socket, { type: "done", id });
      }
    });
  }

  private settle(callId: string, result: CapabilityResult): void {
    const call = this.pending.get(callId);
    if (!call) return;
    clearTimeout(call.timer);
    this.pending.delete(callId);
    call.resolve(result);
  }
}

function routeName(value: string | undefined, field: string): string | undefined {
  const name = value?.trim();
  if (!name) return;

  if (name.length > 64 || /\p{C}/u.test(name)) {
    throw new Error(`Desktop ${field} must be a short label without control characters`);
  }

  return name;
}

function send(socket: WebSocket, value: unknown): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

function sameSecret(given: string, expected: string): boolean {
  const hash = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(given), hash(expected));
}

function failure(code: string, message: string, retryable = false): CapabilityResult {
  return { success: false, error: { code, message, retryable } };
}

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let text = "";
  for await (const chunk of stream) text += chunk;
  return text;
}
