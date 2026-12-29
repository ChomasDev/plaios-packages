import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Displays } from "./displays.js";
import type { Frames } from "./frames.js";
import { fields } from "./validation.js";

const BODY_LIMIT = 1024;
const ASSETS = new Map([
  ["/index.html", "text/html; charset=utf-8"],
  ["/manifest.webmanifest", "application/manifest+json"],
  ["/receiver.css", "text/css; charset=utf-8"],
  ["/receiver.js", "text/javascript; charset=utf-8"],
  ["/icon-192.png", "image/png"],
  ["/icon-512.png", "image/png"],
]);

interface ReceiverOptions {
  host: string;
  port: number;
  publicUrl?: string;
  mediaOrigins: readonly string[];
  displays: Displays;
  frames: Frames;
  notify(event: "paired" | "revoked"): void;
}

class RequestError extends Error {
  constructor(readonly status: number) {
    super("Invalid display request.");
  }
}

async function jsonBody(request: IncomingMessage): Promise<unknown> {
  const type = request.headers["content-type"] ?? "";

  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(type) || request.headers["content-encoding"]) {
    throw new RequestError(415);
  }

  if (Number(request.headers["content-length"]) > BODY_LIMIT) throw new RequestError(413);

  let length = 0;
  const chunks: Buffer[] = [];

  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;

    if (length > BODY_LIMIT) throw new RequestError(413);

    chunks.push(chunk);
  }

  try {
    const body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));

    return JSON.parse(body);
  } catch {
    throw new RequestError(400);
  }
}

function json(response: ServerResponse, data: unknown) {
  response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

export class Receiver {
  readonly #csp: string;
  readonly #options: ReceiverOptions;
  #server?: Server;
  #localUrl: string;
  #window = Date.now();
  #requests = 0;
  #attempts = 0;

  constructor(options: ReceiverOptions) {
    this.#options = options;
    this.#localUrl = this.#url(options.port);
    this.#csp = [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      ["connect-src 'self'", ...options.mediaOrigins].join(" "),
      "img-src 'self' blob:",
      "media-src blob:",
      "manifest-src 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
    ].join("; ");
  }

  #url(port: number) {
    const { host } = this.#options;
    const authority = host.includes(":") ? "[" + host + "]" : host;

    return "http://" + authority + ":" + port;
  }

  get receiverUrl() {
    return this.#options.publicUrl ?? this.#localUrl;
  }

  get running() {
    return this.#server?.listening ?? false;
  }

  async open() {
    const { host, port, displays } = this.#options;
    await displays.init();

    const server = createServer({
      headersTimeout: 8000,
      requestTimeout: 10_000,
      keepAliveTimeout: 5000,
      maxHeaderSize: 8192,
    }, (request, response) => {
      response.setHeader("Content-Security-Policy", this.#csp);
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("Cache-Control", "no-store");

      this.#handle(request, response).catch((error: unknown) => {
        if (response.destroyed || response.headersSent) return;

        if (!request.complete) {
          response.setHeader("Connection", "close");
          request.resume();
        }

        response.writeHead(error instanceof RequestError ? error.status : 503).end();
      });
    });

    server.maxConnections = 64;
    server.maxRequestsPerSocket = 200;
    server.setTimeout(25_000);

    await new Promise<void>((resolve, reject) => {
      const failed = () => reject(new Error("Cannot open the display receiver on the configured address."));

      server.once("error", failed);
      server.listen(port, host, () => {
        server.off("error", failed);
        resolve();
      });
    });

    const address = server.address();

    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Missing receiver address.");
    }

    this.#localUrl = this.#url(address.port);
    this.#server = server;
    server.on("error", () => void this.close());
  }

  async close() {
    const server = this.#server;

    this.#server = undefined;
    this.#options.displays.cancelCode();
    this.#options.frames.close();

    if (!server) return;

    await new Promise<void>((resolve) => {
      const force = setTimeout(() => server.closeAllConnections(), 250);

      server.close(() => {
        clearTimeout(force);
        resolve();
      });
      server.closeIdleConnections();
    });
  }

  #allow(request: IncomingMessage) {
    const { host, origin } = request.headers;
    const allowed = [this.#localUrl, this.receiverUrl];

    if (!allowed.some((url) => new URL(url).host === host)) throw new RequestError(403);

    if (origin && !allowed.includes(origin)) throw new RequestError(403);

    const navigation = request.method === "GET" && request.headers["sec-fetch-mode"] === "navigate"
      && (request.url === "/" || request.url === "/index.html");

    if (request.headers["sec-fetch-site"] === "cross-site" && !navigation) throw new RequestError(403);

    if (Date.now() - this.#window >= 60_000) {
      this.#window = Date.now();
      this.#attempts = 0;
      this.#requests = 0;
    }

    // One fixed-size budget behind a private proxy. Never trust a client-supplied forwarding header.
    if (++this.#requests > 3000) throw new RequestError(429);

    if (request.url === "/api/pair" && ++this.#attempts > 12) throw new RequestError(429);
  }

  async #handle(request: IncomingMessage, response: ServerResponse) {
    this.#allow(request);

    const path = request.url === "/" ? "/index.html" : request.url ?? "";
    const type = ASSETS.get(path);
    const get = request.method === "GET";
    const post = request.method === "POST";

    if (get && (request.headers["transfer-encoding"] || Number(request.headers["content-length"]) > 0)) {
      throw new RequestError(400);
    }

    if (type && get) {
      // Only a literal map key is ever passed to the filesystem.
      const bytes = await readFile(new URL("../../receiver" + path, import.meta.url));

      response.writeHead(200, { "Content-Type": type }).end(bytes);
      return;
    }

    const { displays, frames, notify } = this.#options;
    const poll = get && path.match(/^\/api\/frame(?:\?after=([\w-]{1,128}))?$/);

    if (!poll && !(post && ["/api/pair", "/api/ack", "/api/unpair"].includes(path))) {
      throw new RequestError(404);
    }

    const body = post ? await jsonBody(request) : undefined;

    if (!this.running || response.destroyed) throw new RequestError(503);

    if (path === "/api/pair") {
      if (!fields(body, ["code"]) || typeof body.code !== "string" || !/^\d{8}$/.test(body.code)) {
        throw new RequestError(400);
      }

      const credentials = await displays.redeem(body.code);

      if (!credentials) throw new RequestError(401);

      if (!this.running || response.destroyed) {
        await displays.revoke(credentials.displayId);
        return;
      }

      notify("paired");
      json(response, credentials);
      return;
    }

    if (request.headersDistinct.authorization?.length !== 1) throw new RequestError(401);

    const id = await displays.authenticate(request.headers.authorization);

    if (!id) throw new RequestError(401);

    if (!this.running || response.destroyed) throw new RequestError(503);

    if (poll) {
      const controller = new AbortController();
      response.once("close", () => controller.abort());

      const result = await frames.poll(id, poll[1], controller.signal);

      if (response.destroyed) return;

      if (typeof result === "number") {
        if (result === 503) response.setHeader("Connection", "close");

        response.writeHead(result).end();
        return;
      }

      if (result.kind === "image" || result.kind === "video") {
        response.setHeader("X-PLAIOS-Media-Origin", new URL(result.url).origin);
      }

      json(response, result);
      return;
    }

    if (path === "/api/ack") {
      if (!fields(body, ["id"]) || typeof body.id !== "string" || !/^[\w-]{1,128}$/.test(body.id)) {
        throw new RequestError(400);
      }

      response.writeHead(frames.acknowledge(id, body.id) ? 204 : 409).end();
      return;
    }

    if (!fields(body, [])) throw new RequestError(400);

    if (!await displays.revoke(id)) throw new RequestError(401);

    frames.remove(id);
    notify("revoked");
    response.writeHead(204).end();
  }
}
