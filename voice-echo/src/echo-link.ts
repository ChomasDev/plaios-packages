import { connect, type Socket } from "node:net";
import { encodeEvent, WyomingReader, type WyomingEvent } from "./wyoming.js";

const CONNECT_TIMEOUT_MS = 10_000;
const PING_EVERY_MS = 15_000;
const DEAD_AFTER_MS = 45_000;
const MAX_RETRY_MS = 30_000;

export interface EchoLinkHandlers {
  onEvent(event: WyomingEvent): void;
  onDisconnected(): void;
}

/** The connection to one Echo running echo-dot-assist. The Echo is the server and serves a single client. */
export class EchoLink {
  lastError?: string;
  isConnected = false;
  private socket?: Socket;
  private retry?: NodeJS.Timeout;
  private retryMs = 1_000;
  private isStopped = true;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly handlers: EchoLinkHandlers,
  ) {}

  start(): void {
    this.isStopped = false;
    this.open();
  }

  stop(): void {
    this.isStopped = true;
    clearTimeout(this.retry);
    // end() and not destroy(): the last event (audio-stop) must still reach the Echo.
    this.socket?.end();
  }

  send(type: string, data?: Record<string, unknown>, payload?: Buffer): void {
    if (!this.isConnected) return;

    this.socket?.write(encodeEvent(type, data, payload));
  }

  private open(): void {
    const reader = new WyomingReader();
    const socket = connect({ host: this.host, port: this.port });
    let heardAt = Date.now();
    this.socket = socket;

    const connectTimer = setTimeout(() => socket.destroy(new Error("connection timed out")), CONNECT_TIMEOUT_MS);
    const pingTimer = setInterval(() => {
      if (Date.now() - heardAt > DEAD_AFTER_MS) {
        socket.destroy(new Error("the Echo stopped answering"));
        return;
      }

      this.send("ping");
    }, PING_EVERY_MS);

    socket.setNoDelay(true);

    socket.on("connect", () => {
      clearTimeout(connectTimer);
      heardAt = Date.now();
      this.isConnected = true;
      this.lastError = undefined;
      this.retryMs = 1_000;
      this.send("describe");
      this.send("run-satellite");
    });

    socket.on("data", (bytes) => {
      heardAt = Date.now();

      try {
        for (const event of reader.feed(bytes)) this.receive(event);
      } catch (error) {
        socket.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    });

    socket.on("error", (error) => { this.lastError = error.message; });

    socket.on("close", () => {
      clearTimeout(connectTimer);
      clearInterval(pingTimer);
      this.isConnected = false;
      this.handlers.onDisconnected();
      this.scheduleRetry();
    });
  }

  private receive(event: WyomingEvent): void {
    if (event.type === "ping") {
      this.send("pong", event.data);
      return;
    }

    this.handlers.onEvent(event);
  }

  private scheduleRetry(): void {
    if (this.isStopped) return;

    this.retry = setTimeout(() => this.open(), this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
  }
}
