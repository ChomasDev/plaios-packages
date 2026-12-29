import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Script } from "node:vm";

const receiver = new URL("../receiver/", import.meta.url);
const asset = name => readFileSync(new URL(name, receiver));
const html = asset("index.html").toString();
const source = asset("receiver.js").toString();
const script = new Script(source, { filename: "receiver.js" });
const key = "plaios.display.v1";
const credentials = { token: "private-receiver-key", name: "Sala", displayId: "living" };
const origin = "https://media.example.test";
const mediaHeaders = { "X-PLAIOS-Media-Origin": origin };
const start = Date.UTC(2026, 11, 12);
const expiresAt = new Date(start + 60_000).toISOString();
const message = { id: "a", expiresAt, kind: "text", title: "Agenda", body: "Partenza alle 10" };

class Element extends EventTarget {
  children = [];
  dataset = {};
  text = "";

  constructor(tag) {
    super();
    this.tag = tag;
  }

  get textContent() { return this.text + this.children.map(node => node.textContent).join(""); }
  set textContent(value) { this.text = value; this.children = []; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.text = ""; this.children = nodes; }
  querySelector(tag) { return this.children.find(node => node.tag === tag); }
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  pause() { this.paused = true; }
  load() { this.loaded = true; }
  focus() { this.focused = true; }
  select() { this.selected = true; }

  emit(type, fields = {}) {
    this.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), fields));
  }
}

// Run the actual static script with an isolated DOM, clock, origin storage and pending requests.
function screen({ saved = credentials, locks, reducedMotion = false } = {}) {
  const ui = {};

  for (const [markup, tag, id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g)) {
    ui[id] = new Element(tag);
    ui[id].hidden = /\bhidden\b/.test(markup);
  }

  const document = new Element("document");
  const window = new Element("window");
  const navigator = { onLine: true, locks };
  const storage = new Map(saved ? [[key, JSON.stringify(saved)]] : []);
  const timers = new Map();
  const calls = [];
  let now = start;
  let scrolls = 0;

  document.createElement = tag => new Element(tag);
  document.getElementById = id => ui[id];
  document.fullscreenEnabled = true;
  document.documentElement = {
    requestFullscreen() {
      document.fullscreenElement = this;
      document.emit("fullscreenchange");
    },
  };
  document.exitFullscreen = () => {
    document.fullscreenElement = null;
    document.emit("fullscreenchange");
  };
  window.confirm = () => true;
  window.scrollTo = () => scrolls++;

  function fetch(url, options) {
    const { promise, resolve, reject } = Promise.withResolvers();
    const call = { url, ...options, resolve };
    calls.push(call);
    options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });

    return promise;
  }

  script.runInNewContext({
    document,
    window,
    navigator,
    fetch,
    URL,
    Blob,
    AbortController,
    Date: { now: () => now, parse: Date.parse },
    matchMedia: () => ({ matches: reducedMotion }),
    localStorage: {
      getItem: name => storage.get(name) ?? null,
      setItem: (name, value) => storage.set(name, value),
      removeItem: name => storage.delete(name),
    },
    setTimeout(callback, ms) {
      timers.set(callback, now + ms);
      return callback;
    },
    clearTimeout: callback => timers.delete(callback),
  });

  function pending() {
    return calls.filter(call => !call.done && !call.signal.aborted);
  }

  async function answer(path, status, data, headers) {
    const call = pending().find(request => request.url === path);
    assert.ok(call, "Missing request " + path);
    call.done = true;
    const body = data instanceof Uint8Array ? data : JSON.stringify(data);
    call.resolve(new Response(body, { status, headers }));
    await setImmediate();

    return call;
  }

  async function tick(ms, suspended = false) {
    now += ms;

    for (const [callback, deadline] of timers) {
      if (suspended || deadline > now) continue;

      timers.delete(callback);
      callback();
    }

    await setImmediate();
  }

  return {
    ui, window, document, navigator, calls, storage, pending, answer, tick,
    scrolls: () => scrolls,
    frame: (data, headers) => answer(pending().find(call => call.url.startsWith("/api/frame"))?.url, 200, data, headers),
    ack: (status = 204) => answer("/api/ack", status),
  };
}

test("root assets support Home Screen installation without inline code or a private cache", () => {
  const manifest = JSON.parse(asset("manifest.webmanifest"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.match(html, /rel="apple-touch-icon" href="\/icon-192.png"/);
  assert.match(html, /<script type="module" src="\/receiver.js"><\/script>/);
  assert.match(html, /href="\/receiver.css"/);
  assert.match(html, /Ray-Ban Meta/);
  assert.match(html, /Even G2/);
  assert.match(html, /background/);
  assert.doesNotMatch(html, /<style\b|\s(?:style|on\w+)=|https?:\/\//i);
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|serviceWorker|console\.|eval\(/);
  assert.match(asset("receiver.css").toString(), /prefers-reduced-motion/);

  for (const icon of manifest.icons) {
    const png = asset(icon.src.slice(1));
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16) + "x" + png.readUInt32BE(20), icon.sizes);
  }
});

test("pairing preserves leading zeroes, sends only same-origin JSON and keeps frame data ephemeral", async () => {
  const app = screen({ saved: null });
  const { ui } = app;
  ui.code.value = "1234";
  ui.pairing.emit("submit");
  assert.equal(app.calls.length, 0);

  ui.code.emit("paste", { clipboardData: { getData: () => "0012 3456" } });
  ui.pairing.emit("submit");
  ui.pairing.emit("submit");
  assert.equal(app.calls.length, 1);

  const pair = await app.answer("/api/pair", 200, credentials);
  assert.deepEqual(JSON.parse(pair.body), { code: "00123456" });
  assert.equal(pair.headers.Authorization, undefined);
  assert.equal(ui.code.value, "");
  assert.equal(ui.name.textContent, credentials.name);
  assert.equal(ui.pairing.hidden, true);

  const data = { ...message, id: "a & b", body: "<img src=x onerror=alert(1)>" };
  await app.frame(data);
  assert.equal(ui.content.textContent, data.body);
  assert.equal(ui.content.children[0].tag, "p");
  assert.equal(app.storage.get(key).includes(data.body), false);

  const ack = await app.ack();
  assert.deepEqual(JSON.parse(ack.body), { id: data.id });
  assert.equal(app.pending()[0].url, "/api/frame?after=a%20%26%20b");

  for (const call of app.calls) {
    assert.equal(call.mode, "same-origin");
    assert.equal(call.credentials, "omit");
    assert.equal(call.cache, "no-store");
    assert.equal(call.redirect, "error");
    assert.equal(call.referrerPolicy, "origin");
    assert.equal(call.url.includes(credentials.token), false);

    if (call !== pair) assert.equal(call.headers.Authorization, "Bearer " + credentials.token);

    if (call.method === "POST") assert.equal(call.headers["Content-Type"], "application/json");
  }
});

test("dismissal and cursor survive duplicates and reload, even after an ACK conflict", async () => {
  const app = screen();
  await app.frame(message);
  app.ui.dismiss.emit("click");
  await app.ack(409);
  await app.frame(message);
  assert.equal(app.ui.frame.hidden, true);
  assert.equal(app.ui.content.textContent, "");
  assert.equal(app.scrolls(), 1);
  assert.equal(app.pending().length, 0);
  await app.tick(1000);
  assert.equal(app.pending()[0].url, "/api/frame?after=a");

  const restored = screen({ saved: JSON.parse(app.storage.get(key)) });
  assert.equal(restored.pending()[0].url, "/api/frame?after=a");
  await restored.frame(message);
  assert.equal(restored.scrolls(), 0);
});

test("ACK retries use bounded backoff without redisplay and a 401 erases the credential", async () => {
  const app = screen();
  await app.frame(message);

  for (const wait of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    await app.ack(503);
    await app.tick(wait - 1);
    assert.equal(app.pending().length, 0);
    await app.tick(1);
    assert.equal(app.pending()[0].url, "/api/ack");
  }

  assert.equal(app.scrolls(), 1);
  const restored = screen({ saved: JSON.parse(app.storage.get(key)) });
  await restored.ack(401);
  assert.equal(restored.storage.size, 0);
  assert.equal(restored.ui.pairing.hidden, false);
  assert.match(restored.ui["pair-error"].textContent, /revocato/);
  assert.equal(restored.pending().length, 0);
});

test("stale polls stop while hidden, foreground resumes once and expiry works offline", async () => {
  const app = screen();
  const { ui, document, window, navigator } = app;
  await app.frame({ ...message, kind: "list", items: ["Treno", "Hotel"] });
  assert.equal(ui.content.children[0].children.length, 2);
  await app.ack();
  document.hidden = true;
  document.emit("visibilitychange");
  assert.equal(app.pending().length, 0);
  assert.equal(ui.frame.hidden, true);
  await app.tick(61_000, true);
  document.hidden = false;
  document.emit("visibilitychange");
  window.emit("pageshow");
  window.emit("online");
  assert.equal(app.pending().length, 1);
  assert.equal(ui.content.textContent, "");

  await app.frame({ ...message, id: "b", expiresAt: new Date(start + 65_000).toISOString() });
  navigator.onLine = false;
  window.emit("offline");
  assert.equal(ui.frame.hidden, false);
  await app.tick(4000);
  assert.equal(ui.frame.hidden, true);
  assert.equal(app.pending().length, 0);
  navigator.onLine = true;
  window.emit("online");
  await app.ack();
  await app.answer("/api/frame?after=b", 401);
  assert.equal(app.storage.size, 0);
});

test("chart rows retain native labels, signed values, proportional bars and an explicit clear", async () => {
  const app = screen();
  const values = [{ label: "Ieri", value: -2.5 }, { label: "Oggi", value: 5 }];
  await app.frame({ ...message, kind: "chart", values });
  const chart = app.ui.content.children[0];
  const [left, right] = chart.children;
  assert.equal(chart.className, "chart mixed");
  assert.equal(left.className, "negative");
  assert.equal(left.textContent, "Ieri-2,5");
  assert.equal(left.children[2].children[0].value, .5);
  assert.equal(right.children[2].children[0].value, 1);
  await app.ack();
  await app.frame({ kind: "clear", id: "b", expiresAt });
  assert.equal(app.ui.content.textContent, "");
  assert.equal(app.ui.frame.hidden, true);
  await app.ack();

  await app.frame({ ...message, id: "c", expiresAt: new Date(start - 1).toISOString() });
  assert.equal(app.ui.frame.hidden, true);
  assert.equal(app.pending()[0].url, "/api/frame?after=c");
});

test("no request or ACK for malformed frames or media without an exact trusted HTTPS origin", async () => {
  const cases = [
    { kind: "image", url: "javascript:alert(1)" },
    { kind: "video", url: "data:video/mp4,abc" },
    { kind: "image", url: "https://media.example.test.evil/image.png" },
    { kind: "video", url: "https://user:pass@media.example.test/video.mp4" },
    { kind: "image", url: "http://media.example.test/1" },
    { kind: "image", url: "https:media.example.test/image.png" },
    { kind: "image", url: origin + "/" + credentials.token },
    { kind: "image", url: "/api/unpair" },
    { kind: "html", body: "<script></script>" },
    { kind: "list", items: ["ok", { html: "malformed" }] },
    { kind: "list", items: Array(101).fill("value") },
    { kind: "list", items: ["y".repeat(513)] },
    { kind: "chart", values: [{ label: "z".repeat(161), value: 1 }] },
    { kind: "chart", values: [{ label: "N", value: "invalid" }] },
    { title: "x".repeat(161) },
    { id: credentials.token },
    { expiresAt: "tomorrow" },
  ];

  for (const bad of cases) {
    const app = screen();
    await app.frame({ ...message, ...bad }, mediaHeaders);
    assert.equal(app.calls.length, 1);
    assert.equal(app.ui.frame.hidden, true);
    assert.equal(app.ui.status.dataset.state, "retry");
  }

  const app = screen();
  await app.frame({ ...message, kind: "image", url: origin + "/x" });
  assert.equal(app.calls.length, 1);
});

test("media use isolated fetches and temporary blob URLs, without credentials or redirects", async () => {
  const app = screen({ reducedMotion: true });
  const url = origin + "/clip";
  await app.frame({ ...message, kind: "video", url }, mediaHeaders);
  const call = await app.answer(url, 200, new Uint8Array([0, 1]), { "Content-Type": "video/mp4" });
  assert.equal(call.headers, undefined);
  assert.equal(call.mode, "cors");
  assert.equal(call.credentials, "omit");
  assert.equal(call.redirect, "error");
  assert.equal(call.cache, "no-store");
  assert.equal(call.referrerPolicy, "no-referrer");

  const video = app.ui.content.querySelector("video");
  const objectUrl = video.src;
  assert.equal(video.autoplay, false);
  assert.equal(video.controls, true);
  assert.equal(video.playsInline, true);
  assert.equal(video.muted, true);
  assert.equal(resolveObjectURL(objectUrl).type, "video/mp4");
  await app.ack();

  await app.frame({ ...message, id: "b", kind: "image", url }, mediaHeaders);
  assert.equal(video.paused, true);
  assert.equal(video.src, undefined);
  assert.equal(resolveObjectURL(objectUrl), undefined);
  await app.answer(url, 200, new Uint8Array([1]), { "Content-Type": "image/png" });
  const image = app.ui.content.querySelector("img");
  assert.equal(image.alt, message.title);
  assert.equal(resolveObjectURL(image.src).type, "image/png");
  app.ui.dismiss.emit("click");
  assert.equal(resolveObjectURL(image.src), undefined);
});

test("executable media are rejected, and dismiss cancels any in-flight download", async () => {
  const app = screen();
  const url = origin + "/preview";
  const image = { ...message, kind: "image", url };
  await app.frame(image, mediaHeaders);
  await app.answer(url, 200, new Uint8Array([1]), { "Content-Type": "image/svg+xml" });
  assert.match(app.ui.content.textContent, /non disponibile/);
  assert.equal(app.ui.content.querySelector("img"), undefined);
  await app.ack();

  await app.frame({ ...image, id: "b" }, mediaHeaders);
  const download = app.pending().find(call => call.url === url);
  app.ui.dismiss.emit("click");
  assert.equal(download.signal.aborted, true);
  await setImmediate();
  assert.equal(app.ui.content.textContent, "");
});

test("Escape dismisses outside fullscreen and local unpair clears data even when the host fails", async () => {
  const app = screen();
  await app.frame(message);
  app.ui.fullscreen.emit("click");
  assert.equal(app.ui.fullscreen["aria-pressed"], "true");
  app.document.emit("keydown", { key: "Escape" });
  assert.equal(app.ui.frame.hidden, false);
  app.ui.fullscreen.emit("click");
  app.document.emit("keydown", { key: "Escape" });
  assert.equal(app.ui.frame.hidden, true);
  app.ui.unpair.emit("click");
  const request = await app.answer("/api/unpair", 503);
  assert.equal(request.headers.Authorization, "Bearer " + credentials.token);
  assert.equal(request.body, "{}");
  assert.equal(app.storage.size, 0);
  assert.equal(app.pending().length, 0);
  assert.match(app.ui["pair-error"].textContent, /Revoca/);
});

test("a hung poll times out, idle responses are throttled, and storage revocation cancels the loop", async () => {
  const app = screen();
  await app.tick(30_000);
  assert.equal(app.calls[0].signal.aborted, true);
  assert.equal(app.ui.status.dataset.state, "retry");
  await app.tick(1000);
  await app.answer("/api/frame", 204);
  assert.equal(app.pending().length, 0);
  await app.tick(1000);
  await app.frame(message);
  app.storage.delete(key);
  app.window.emit("storage", { key });
  assert.equal(app.ui.pairing.hidden, false);
  assert.equal(app.ui.content.textContent, "");
  assert.equal(app.pending().length, 0);
});

test("Web Locks allow just one active poll across tabs until a page is hidden", async () => {
  let available = Promise.resolve();
  const locks = {
    request(name, { signal }, receive) {
      assert.equal(name, key);
      available = available.then(() => signal.aborted ? undefined : receive());
      return available;
    },
  };
  const first = screen({ locks });
  const second = screen({ locks });
  await setImmediate();
  assert.equal(first.pending().length, 1);
  assert.equal(second.pending().length, 0);
  second.storage.set(key, JSON.stringify({ ...credentials, after: "latest" }));
  first.window.emit("pagehide");
  await setImmediate();
  assert.equal(first.pending().length, 0);
  assert.equal(second.pending().length, 1);
  assert.equal(second.pending()[0].url, "/api/frame?after=latest");
});

test("a failed cursor write must never generate a false acknowledgement", async () => {
  const app = screen();
  app.storage.set = () => {
    throw new DOMException("Full", "QuotaExceededError");
  };
  await app.frame(message);
  assert.equal(app.ui.status.textContent, "Archiviazione non disponibile");
  assert.equal(app.ui.frame.hidden, true);
  assert.equal(app.pending().length, 0);
  delete app.storage.set;
  await app.tick(1000);
  assert.equal(app.pending()[0].url, "/api/frame");
  await app.frame(message);
  assert.equal(app.ui.frame.hidden, false);
  await app.ack();
});

test("oversized or undecodable images fail locally and release their blob URLs", async () => {
  const app = screen();
  const url = origin + "/large";
  const image = { ...message, kind: "image", url };
  await app.frame(image, mediaHeaders);
  await app.answer(url, 200, new Uint8Array([0]), {
    "Content-Type": "image/png",
    "Content-Length": "16777217",
  });
  assert.match(app.ui.content.textContent, /non disponibile/);
  await app.ack();

  await app.frame({ ...image, id: "b" }, mediaHeaders);
  await app.answer(url, 200, new Uint8Array([0]), { "Content-Type": "image/jpeg" });
  const element = app.ui.content.querySelector("img");
  element.emit("error");
  assert.equal(resolveObjectURL(element.src), undefined);
  assert.match(app.ui.content.textContent, /non disponibile/);
});

test("failed pairing never persists a credential and denied storage triggers server revocation", async () => {
  const app = screen({ saved: null });
  app.ui.code.value = "12345678";
  app.ui.pairing.emit("submit");
  await app.answer("/api/pair", 401);
  assert.match(app.ui["pair-error"].textContent, /scaduto/);
  app.ui.pairing.emit("submit");
  await app.answer("/api/pair", 429);
  assert.match(app.ui["pair-error"].textContent, /Attendi/);
  assert.equal(app.storage.size, 0);

  app.storage.set = () => {
    throw new DOMException("Denied", "SecurityError");
  };
  app.ui.pairing.emit("submit");
  await app.answer("/api/pair", 200, credentials);
  const revoke = await app.answer("/api/unpair", 204);
  assert.equal(revoke.headers.Authorization, "Bearer " + credentials.token);
  assert.equal(app.storage.size, 0);
  assert.equal(app.pending().length, 0);
  assert.match(app.ui["pair-error"].textContent, /dati del sito/);
});

test("bad persisted cursors cannot reflect a token in the URL or send an empty ACK", () => {
  for (const cursor of [{ after: credentials.token }, { pending: true }]) {
    const app = screen({ saved: { ...credentials, ...cursor } });
    assert.equal(app.calls.length, 0);
    assert.equal(app.ui.pairing.hidden, false);
  }
});
