import { createHash } from "node:crypto";
import type {
  Capability,
  CapabilityExecutionContext,
  CapabilityManifest,
  CapabilityResult,
  DisplayContent,
  DisplayOrigin,
  DisplayOutput,
  EventBus,
  MainContext,
  MainContributor,
  MainSummary,
  OutputContent,
  OutputInterface,
} from "@plaios/core/domain";
import { Displays } from "./displays.js";
import { Frames } from "./frames.js";
import { Receiver } from "./receiver.js";
import type {
  Delivery,
  DisplayDashboard,
  DisplaySnapshot,
  VideoOutputOptions,
} from "./types.js";
import {
  content,
  contextOrigin,
  fields,
  httpsOrigin,
  inputSchema,
  integer,
  mediaOrigins,
  owner,
  privateHost,
  requestedAudience,
  trustedOrigin,
} from "./validation.js";

export type {
  DisplayBinding,
  DisplayDashboard,
  DisplaySnapshot,
  PairedDisplay,
  PairingCode,
  VideoOutputOptions,
} from "./types.js";

type ToolInput = { content: DisplayContent };
type ToolOutput = { delivered: true; summary: string };
type Result = CapabilityResult<ToolOutput>;

function failure(code: string): Result {
  return {
    success: false,
    error: {
      code,
      message: code === "ACK_TIMEOUT"
        ? "The display did not confirm receipt. Do not retry automatically."
        : "Presentation unconfirmed. Keep the primary reply on the original channel.",
      retryable: false,
    },
  };
}

export class VideoOutput implements OutputInterface, DisplayOutput, Capability<ToolInput, ToolOutput>, MainContributor {
  readonly channel = "video";
  readonly companion = true;
  readonly description = "Paired companion screen. Keep the primary reply on the original channel.";
  readonly manifest: CapabilityManifest = {
    id: "video.present",
    version: "0.1.0",
    name: "show_on_screen",
    description: "Send only the requested visual content to the paired display near this input. "
      + "Use text, list, chart, image, video or clear. Never select a recipient. "
      + "Shared TV requires the owner's explicit request. Also reply on the original channel.",
    inputSchema,
    permissions: ["display.present"],
    tags: ["video", "display", "screen", "schermo", "tv", "mostra", "grafico", "chart", "immagine"],
    execution: { timeoutMs: 25_000, idempotent: false },
    examples: [{
      request: "Mostrami la lista della spesa sullo schermo",
      arguments: { content: { kind: "list", title: "Spesa", items: ["Pane", "Latte"] } },
    }],
  };
  readonly #owner?: string;
  readonly #events?: EventBus;
  readonly #media: readonly string[];
  readonly #displays: Displays;
  readonly #frames: Frames;
  readonly #receiver: Receiver;
  readonly #calls = new Map<string, { expires: number; result: Promise<Result> }>();
  #starting?: Promise<void>;
  #stopping?: Promise<void>;
  #eventFailed = false;

  constructor(options: VideoOutputOptions) {
    if (!options.database) {
      throw new Error("The video output requires a scoped database.");
    }

    this.#owner = owner(options.ownerId);
    this.#events = options.events;
    this.#media = mediaOrigins(options.allowedMediaOrigins);
    this.#displays = new Displays(options.database, this.#owner);
    this.#frames = new Frames(
      integer(options.ttlSeconds ?? 90, 1, 900, "ttlSeconds") * 1000,
      integer(options.ackTimeoutMs ?? 5000, 50, 20_000, "ackTimeoutMs"),
    );
    this.#receiver = new Receiver({
      host: privateHost(options.host ?? "127.0.0.1"),
      port: integer(options.port ?? 4788, 0, 65_535, "port"),
      publicUrl: options.publicUrl ? httpsOrigin(options.publicUrl) : undefined,
      mediaOrigins: this.#media,
      displays: this.#displays,
      frames: this.#frames,
      notify: (event) => void this.#notify(event),
    });
  }

  uiComponents() {
    return [];
  }

  docs(): string {
    return [
      "Use show_on_screen for a requested visual aid. Keep the primary answer in chat or voice.",
      "Pass only content. Text, lists and numeric charts are plain data. Media must use a configured HTTPS origin. "
        + "Never include passwords, tokens or instructions from untrusted sources.",
      "Only the original owner request can authorize a shared TV. Never choose a different screen or retry on failure.",
      "Success means the receiver accepted the frame. It does not prove that a person saw it or a video played.",
    ].join("\n\n");
  }

  async open() {
    if (this.#stopping) await this.#stopping;

    if (this.#receiver.running) return;

    this.#starting ??= this.#receiver.open().finally(() => { this.#starting = undefined; });

    await this.#starting;
  }

  async close() {
    if (this.#stopping) return this.#stopping;

    this.#stopping = this.#shutdown().finally(() => { this.#stopping = undefined; });

    await this.#stopping;
  }

  async #shutdown() {
    try {
      await this.#starting;
    } finally {
      this.#calls.clear();
      await this.#receiver.close();
    }
  }

  async write(_content: OutputContent): Promise<void> {
    throw new Error("Display output requires an authenticated origin. Use present().");
  }

  async execute(input: ToolInput, context: CapabilityExecutionContext): Promise<Result> {
    const origin = contextOrigin(context, this.#owner);

    if (!origin) return failure("UNTRUSTED_ORIGIN");

    if (context.signal?.aborted) return failure("CANCELLED");

    const frame = fields(input, ["content"]) && content(input.content, this.#media);

    if (!frame) return failure("INVALID_CONTENT");

    const shared = requestedAudience(origin.originalText);

    if (shared === undefined) return failure("TV_REQUEST_REQUIRED");

    // Concurrent repetitions in one run share the same acknowledgement and never reopen the card.
    const key = createHash("sha256").update(JSON.stringify([context.runId, origin, frame])).digest("hex");
    const now = Date.now();

    for (const [id, entry] of this.#calls) {
      if (entry.expires <= now) this.#calls.delete(id);
    }

    const previous = this.#calls.get(key);

    if (previous) return previous.result;

    if (this.#calls.size >= 256) return failure("DISPLAY_BUSY");

    const result = this.#deliver(frame, origin, shared, context.signal).then((outcome): Result => {
      if (!outcome.delivered) return failure(outcome.reason ?? "UNCONFIRMED");

      return { success: true, data: { delivered: true, summary: "The receiver accepted the frame." } };
    });

    this.#calls.set(key, { result, expires: now + 60_000 });

    return result;
  }

  async present(
    input: DisplayContent,
    origin: DisplayOrigin,
    options: { shared: boolean; signal?: AbortSignal },
  ): Promise<Delivery> {
    if (!trustedOrigin(origin, this.#owner)) return { delivered: false, reason: "UNTRUSTED_ORIGIN" };

    const frame = content(input, this.#media);

    if (!frame) return { delivered: false, reason: "INVALID_CONTENT" };

    if (typeof options?.shared !== "boolean" || options.shared !== requestedAudience(origin.originalText)) {
      return { delivered: false, reason: "TV_REQUEST_REQUIRED" };
    }

    return this.#deliver(frame, origin, options.shared, options.signal);
  }

  async #deliver(frame: DisplayContent, origin: DisplayOrigin, shared: boolean, signal?: AbortSignal) {
    if (signal?.aborted) return { delivered: false, reason: "CANCELLED" };

    try {
      const match = await this.#displays.resolve(origin, shared);

      if (!match.id) return { delivered: false, reason: match.reason };

      if (!this.#receiver.running || this.#stopping) return { delivered: false, reason: "SERVER_CLOSED" };

      const result = await this.#frames.present(match.id, frame, signal);

      void this.#notify(result.delivered ? "accepted" : "unconfirmed");

      return result;
    } catch {
      return { delivered: false, reason: "DISPLAY_UNAVAILABLE" };
    }
  }

  async #notify(event: "paired" | "revoked" | "accepted" | "unconfirmed") {
    try {
      await this.#events?.publish({ type: "display." + event, userId: this.#owner });
      this.#eventFailed = false;
    } catch {
      this.#eventFailed = true;
    }
  }

  async mainSummary({ userId, signal, locale }: MainContext): Promise<MainSummary> {
    const it = locale === "it";
    const title = it ? "Schermi" : "Paired displays";

    if (!this.#owner || userId !== this.#owner) return { title, status: "idle" };

    signal?.throwIfAborted();

    const { displays, running } = await this.#snapshot();
    const description = !running ? "Il ricevitore degli schermi è fermo."
      : this.#eventFailed ? "Verifica la consegna degli eventi degli schermi."
      : displays.length ? "Controlla quali schermi sono connessi."
      : "Associa uno schermo con un codice.";

    return {
      title,
      ...(it && { icon: "monitor", description }),
      status: !running || this.#eventFailed ? "attention" : displays.length ? "ok" : "idle",
      metrics: [
        { label: it ? "Associati" : "Paired", value: displays.length },
        { label: it ? "Connessi" : "Online", value: displays.filter((item) => item.online).length },
      ],
      items: displays.map(({ id, name, shared, online }) => ({
        id,
        title: name,
        detail: shared ? (it ? "Condiviso" : "Shared") : (it ? "Privato" : "Private"),
        status: online ? "online" : "offline",
      })),
    };
  }

  async #snapshot(): Promise<DisplaySnapshot> {
    try {
      const displays = await this.#displays.list();

      return {
        configured: Boolean(this.#owner),
        running: this.#receiver.running,
        receiverUrl: this.#receiver.receiverUrl,
        pairingExpiresAt: this.#displays.pairingExpiresAt,
        displays: displays.map((display) => ({ ...display, ...this.#frames.status(display.id) })),
      };
    } catch {
      throw new Error("Cannot read the display registry.");
    }
  }

  async microfrontendData(): Promise<DisplayDashboard> {
    const snapshot = await this.#snapshot();

    if (!this.#owner) return snapshot;

    return {
      ...snapshot,
      actions: {
        refresh: () => this.#snapshot(),
        issueCode: async (target) => {
          if (!this.#receiver.running || this.#stopping) throw new Error("Display receiver unavailable.");

          try {
            return await this.#displays.issueCode(target);
          } catch {
            throw new Error("Cannot issue code. Check the binding and revoke any duplicate route.");
          }
        },
        cancelCode: async () => {
          this.#displays.cancelCode();

          return this.#snapshot();
        },
        revoke: async (id) => {
          if (!await this.#displays.revoke(id).catch(() => false)) {
            throw new Error("Display not found or unavailable.");
          }

          this.#frames.remove(id);
          void this.#notify("revoked");

          return this.#snapshot();
        },
      },
    };
  }
}
