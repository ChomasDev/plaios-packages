import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer, type ViteDevServer } from "vite";
import { createBrowserViteConfig } from "#vendor/build/vite.js";
import { localProviderPlugins } from "#vendor/server/providers/local.js";
import { apiNotFoundPlugin } from "#vendor/server/standalone/api-not-found.js";
import type { ServerSettings } from "./server.js";

async function createApp(settings: ServerSettings, listener: Server): Promise<ViteDevServer> {
  const root = dirname(fileURLToPath(import.meta.resolve("#vendor/package.json")));
  const cacheDir = resolve(".vite");
  const providers = localProviderPlugins({
    embedded: {
      googleMapsApiKey: settings.googleMapsApiKey,
      openAiApiKey: settings.openAiApiKey,
    },
  });
  const app = createBrowserViteConfig({
    plugins: [...providers, apiNotFoundPlugin()],
    mapboxAccessToken: settings.mapboxAccessToken,
    mapboxStyle: settings.mapboxStyle,
    embedded: true,
    host: settings.host,
    port: settings.port,
  });

  return createViteServer({
    ...app,
    root,
    cacheDir,
    configFile: false,
    envFile: false,
    envPrefix: [],
    logLevel: "silent",
    server: {
      ...app.server,
      middlewareMode: { server: listener },
      // Vite still injects its browser client in middleware mode. Reuse this one loopback port.
      hmr: { server: listener, clientPort: settings.port, overlay: false },
      watch: null,
      cors: false,
      fs: {
        ...app.server?.fs,
        strict: true,
        allow: [root, cacheDir],
      },
    },
  });
}

function handlerFor(app: ViteDevServer, { port }: ServerSettings): RequestListener {
  const suffix = port === 80 ? "" : ":" + port;
  const hosts = new Set(["127.0.0.1", "[::1]", "localhost"].map((host) => host + suffix));

  return (request, response) => {
    const { host, origin } = request.headers;

    // Providers are installed before Vite’s own host check.
    if (!host || !hosts.has(host) || (origin !== undefined && origin !== "http://" + host)) {
      response.writeHead(403).end();
      return;
    }

    app.middlewares(request, response);
  };
}

async function serve() {
  const disconnected = once(process, "disconnect");
  const [settings] = await Promise.race([once(process, "message"), disconnected]);

  if (!settings || !process.connected) return;

  const listener = createServer();
  let app: ViteDevServer | undefined;

  try {
    if ((settings.host !== "127.0.0.1" && settings.host !== "::1") ||
        !Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
      throw new Error("Invalid loopback binding.");
    }

    app = await createApp(settings, listener);
    listener.on("request", handlerFor(app, settings));
    listener.listen(settings.port, settings.host);
    await once(listener, "listening");

    if (process.connected) process.send?.("ready");

    await disconnected;
  } catch {
    if (process.connected) process.send?.("unavailable");
  } finally {
    const closed = listener.listening ? once(listener, "close") : undefined;

    if (listener.listening) {
      listener.close();
      listener.closeAllConnections();
    }

    await app?.close();
    await closed;

    if (process.connected) process.disconnect();
  }
}

if (process.send) await serve();
