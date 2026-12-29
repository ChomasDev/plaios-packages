import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface BundledServerOptions {
  baseUrl: string;
  googleMapsApiKey?: string;
  cesiumIonToken?: string;
  mapboxAccessToken?: string;
  mapboxStyle?: string;
  openAiApiKey?: string;
}

export type ServerSettings = Omit<BundledServerOptions, "baseUrl" | "cesiumIonToken"> & {
  host: "127.0.0.1" | "::1";
  port: number;
};

interface Session {
  child: ChildProcess;
  stopped: Promise<boolean>;
}

const START_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 3_000;

export class BundledGodsEyeViewServer {
  private session?: Session;
  private pending = Promise.resolve();

  constructor(private readonly options: BundledServerOptions) {}

  get ready(): boolean {
    return this.session?.child.connected === true;
  }

  ensureStarted(): Promise<void> {
    return this.schedule(async () => {
      if (this.ready) return;

      await this.stop();
      this.session = await launch(settingsFor(this.options));
    });
  }

  close(): Promise<void> {
    return this.schedule(() => this.stop());
  }

  private schedule(operation: () => Promise<void>): Promise<void> {
    const next = this.pending.then(operation);

    // Keep subsequent retries usable after a failed bind, while returning the failure to its caller.
    this.pending = next.catch(() => undefined);

    return next;
  }

  private async stop(): Promise<void> {
    const session = this.session;
    this.session = undefined;

    if (session) await shutdown(session);
  }
}

function settingsFor(options: BundledServerOptions): ServerSettings {
  const url = new URL(options.baseUrl);

  if (url.protocol !== "http:" || url.username || url.password || url.port === "0" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("The bundled globe needs an HTTP loopback address.");
  }

  return {
    host: url.hostname === "[::1]" ? "::1" : "127.0.0.1",
    port: Number(url.port || 80),
    googleMapsApiKey: options.googleMapsApiKey,
    openAiApiKey: options.openAiApiKey,
    mapboxAccessToken: options.mapboxAccessToken,
    mapboxStyle: options.mapboxStyle,
  };
}

async function launch(settings: ServerSettings): Promise<Session> {
  const cwd = await mkdtemp(join(tmpdir(), "plaios-globe-"));
  const removeCache = () => rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  let child: ChildProcess;

  try {
    // Vite mutates NODE_ENV and upstream providers use process.cwd() for caches.
    // The child receives only the explicitly selected settings over a private IPC channel.
    child = fork(new URL("./server-process.js", import.meta.url), [], {
      cwd,
      env: {},
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
  } catch {
    await removeCache();
    throw new Error("Cannot launch the bundled globe.");
  }

  const aborted = new AbortController();
  const closed = new Promise<void>((resolve) => {
    const done = () => {
      aborted.abort();
      resolve();
    };

    // Node can skip "close" after an explicit IPC disconnect. A failed spawn has no "exit".
    child.once("exit", done);
    child.once("close", done);
  });
  const stopped = closed.then(removeCache).then(() => true, () => false);
  const session = { child, stopped };
  const signal = AbortSignal.any([aborted.signal, AbortSignal.timeout(START_TIMEOUT_MS)]);

  child.on("error", () => aborted.abort());

  try {
    const response = once(child, "message", { signal });
    child.send(settings, (error) => {
      if (error) aborted.abort();
    });
    const [status] = await response;

    if (status !== "ready") {
      throw new Error("Server failed to start.");
    }

    return session;
  } catch {
    await shutdown(session);
    throw new Error("Cannot start the bundled globe. Check that the local port is free.");
  }
}

async function shutdown({ child, stopped }: Session): Promise<void> {
  if (child.connected) child.disconnect();

  const timeout = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
  const removed = await stopped;
  clearTimeout(timeout);

  if (!removed) {
    throw new Error("Cannot remove the bundled globe’s temporary cache.");
  }
}
