const storageKey = "plaios.display.v1";
const codePattern = /^[0-9]{8}$/;
const utcPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/;
const byId = id => document.getElementById(id);
const pairing = byId("pairing");
const code = byId("code");
const pair = byId("pair");
const error = byId("pair-error");
const frame = byId("frame");
const content = byId("content");
const fullscreen = byId("fullscreen");
const dismiss = byId("dismiss");
const unpair = byId("unpair");

let session;
let listener;
let expires = 0;
let expiryTimer;
let download;
let objectUrl;

function status(message, state = "") {
  const element = byId("status");
  element.dataset.state = state;

  if (element.textContent !== message) element.textContent = message;
}

function isText(value, limit = 16_384) {
  return typeof value === "string" && value.length <= limit && Boolean(value.trim()) && !value.includes("\0");
}

function isCredential(value) {
  return isText(value?.name, 96) && isText(value.token, 1024)
    && /^[\x21-\x7e]+$/.test(value.token) && !value.name.includes(value.token);
}

function loadSession() {
  const saved = JSON.parse(localStorage.getItem(storageKey));

  if (!isCredential(saved)) return null;

  const { name, token, after, pending } = saved;

  if (after !== undefined && (!isText(after, 256) || after.includes(token))) return null;

  if (pending && !after) return null;

  return { name, token, after, pending: pending === true };
}

function saveSession(next) {
  localStorage.setItem(storageKey, JSON.stringify(next));
  session = next;
}

function validFrame(data, mediaOrigin) {
  if (!isText(data?.id, 256) || data.id.includes(session.token)) return false;

  if (!isText(data.expiresAt, 64) || !utcPattern.test(data.expiresAt)) return false;

  if (!Number.isFinite(Date.parse(data.expiresAt))) return false;

  if (data.kind === "clear") return true;

  if (!isText(data.title, 160)) return false;

  if (data.kind === "text") return isText(data.body);

  if (data.kind === "list") {
    return Array.isArray(data.items) && data.items.length > 0 && data.items.length <= 100
      && data.items.every(item => isText(item, 512));
  }

  if (data.kind === "chart") {
    return Array.isArray(data.values) && data.values.length > 0 && data.values.length <= 100
      && data.values.every(item => isText(item?.label, 160) && Number.isFinite(item.value));
  }

  if (data.kind !== "image" && data.kind !== "video") return false;

  if (!isText(data.url, 4096) || data.url.includes(session.token)) return false;

  if (!/^https:\/\/[^/@\\\s]+(?:\/|$)/i.test(data.url)) return false;

  const url = new URL(data.url);

  return url.origin === mediaOrigin && !url.username && !url.password;
}

function textElement(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  element.dir = "auto";

  return element;
}

function chart(values) {
  const list = document.createElement("ul");
  const maximum = Math.max(...values.map(item => Math.abs(item.value))) || 1;
  const mixed = values.some(item => item.value < 0) && values.some(item => item.value > 0);
  const number = new Intl.NumberFormat("it-IT", { maximumSignificantDigits: 17 });
  list.className = mixed ? "chart mixed" : "chart";

  for (const { label, value } of values) {
    const row = document.createElement("li");
    const amount = textElement("span", number.format(value));
    const track = document.createElement("span");
    const bar = document.createElement("progress");

    if (value < 0) row.className = "negative";

    amount.className = "value";
    track.className = "track";
    track.setAttribute("aria-hidden", "true");
    bar.value = Math.abs(value) / maximum;
    track.append(bar);
    row.append(textElement("span", label), amount, track);
    list.append(row);
  }

  return list;
}

async function mediaBlob(data, signal) {
  const response = await fetch(data.url, {
    signal,
    mode: "cors",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
  });
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const allowed = data.kind === "image" ? /^image\/(png|jpeg|webp|avif|gif)$/ : /^video\/(mp4|webm|ogg)$/;

  if (!response.ok || !allowed.test(type)) {
    throw new Error("Formato non supportato");
  }

  // Check streamed bytes too. Content-Length may be missing or reflect compressed data.
  const limit = (data.kind === "image" ? 16 : 64) * 1024 * 1024;

  if (Number(response.headers.get("content-length")) > limit) {
    throw new Error("File troppo grande");
  }

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;

  while (true) {
    const { done, value } = await reader.read();

    if (done) break;

    size += value.byteLength;

    if (size > limit) {
      throw new Error("File troppo grande");
    }

    chunks.push(value);
  }

  return new Blob(chunks, { type });
}

async function showMedia(data) {
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), 45_000);
  const unavailable = () => {
    if (download === request) {
      releaseMedia();
      content.replaceChildren(textElement("p", "Contenuto multimediale non disponibile."));
    }
  };

  download = request;
  content.append(textElement("p", "Caricamento…"));

  try {
    const blob = await mediaBlob(data, request.signal);

    if (download !== request || request.signal.aborted || Date.now() >= expires) return;

    const image = data.kind === "image";
    const media = document.createElement(image ? "img" : "video");

    if (image) {
      media.alt = data.title;
    } else {
      media.controls = true;
      media.playsInline = true;
      media.muted = true;
      media.autoplay = !matchMedia("(prefers-reduced-motion: reduce)").matches && !document.hidden;
      media.disablePictureInPicture = true;
      media.disableRemotePlayback = true;
      media.setAttribute("aria-labelledby", "title");
    }

    media.addEventListener("error", unavailable, { once: true });
    objectUrl = URL.createObjectURL(blob);
    media.src = objectUrl;
    content.replaceChildren(media);
  } catch {
    unavailable();
  } finally {
    clearTimeout(timeout);
  }
}

function releaseMedia() {
  download?.abort();
  download = null;

  const video = content.querySelector("video");

  if (video) {
    video.pause();
    video.removeAttribute("src");
    video.load();
  }

  if (objectUrl) URL.revokeObjectURL(objectUrl);

  objectUrl = null;
}

function clearFrame() {
  clearTimeout(expiryTimer);
  expires = 0;
  releaseMedia();
  frame.hidden = true;
  byId("title").textContent = "";
  content.replaceChildren();
  byId("waiting").hidden = !session;
  byId("help").hidden = false;
  unpair.hidden = false;
  dismiss.hidden = true;
}

function checkExpiry() {
  clearTimeout(expiryTimer);

  if (!expires) return;

  const remaining = expires - Date.now();

  if (remaining <= 0) {
    clearFrame();
    return;
  }

  expiryTimer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
}

function showFrame(data) {
  clearFrame();

  if (data.kind === "clear" || Date.parse(data.expiresAt) <= Date.now()) return;

  expires = Date.parse(data.expiresAt);
  byId("waiting").hidden = true;
  byId("help").hidden = true;
  byId("help").open = false;
  unpair.hidden = true;
  dismiss.hidden = false;
  byId("title").textContent = data.title;

  if (data.kind === "text") content.append(textElement("p", data.body));

  if (data.kind === "list") {
    const list = document.createElement("ul");

    for (const item of data.items) list.append(textElement("li", item));

    content.append(list);
  }

  if (data.kind === "chart") content.append(chart(data.values));

  if (data.kind === "image" || data.kind === "video") void showMedia(data);

  frame.dataset.dense = String(content.textContent.length > 220 || (data.items || data.values)?.length > 6);
  frame.hidden = false;
  window.scrollTo(0, 0);
  checkExpiry();
}

async function api(path, token, body, signal) {
  const request = new AbortController();
  const abort = () => request.abort();
  const timeout = setTimeout(abort, path.startsWith("/api/frame") ? 30_000 : 12_000);
  const headers = {};

  if (token) headers.Authorization = "Bearer " + token;

  if (body) headers["Content-Type"] = "application/json";

  signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await fetch(path, {
      method: body ? "POST" : "GET",
      mode: "same-origin",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",

      // Keep the Origin of same-origin POSTs intact without sending the page path or query.
      referrerPolicy: "origin",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });

    return {
      status: response.status,
      data: response.status === 200 ? await response.json() : null,
      origin: response.headers.get("X-PLAIOS-Media-Origin"),
    };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

function pause(ms, signal) {
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });

    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });
}

function accept(reply) {
  if (session.pending) {
    if (reply.status !== 204 && reply.status !== 409) {
      throw new Error("Conferma non riuscita");
    }

    saveSession({ ...session, pending: false });
    return;
  }

  if (reply.status === 204) return;

  const data = reply.data;

  if (reply.status !== 200 || !validFrame(data, reply.origin)) {
    throw new Error("Risposta non valida");
  }

  if (data.id === session.after) return;

  // Only ACK after the cursor has been saved. A failed write must leave this frame retrievable.
  saveSession({ ...session, after: data.id, pending: Date.parse(data.expiresAt) > Date.now() });
  showFrame(data);
}

async function receive(signal) {
  let retry = 1000;
  status("Connessione…");

  while (!signal.aborted) {
    try {
      const start = Date.now();
      const { token, after, pending } = session;
      const cursor = after ? "?after=" + encodeURIComponent(after) : "";
      const reply = pending
        ? await api("/api/ack", token, { id: after }, signal)
        : await api("/api/frame" + cursor, token, undefined, signal);

      if (signal.aborted) return;

      if (reply.status === 401) {
        forget("Abbinamento revocato. Genera un nuovo codice in PLAIOS.");
        return;
      }

      accept(reply);
      retry = 1000;
      status("In linea", "connected");

      // Keep a proxy returning instant 204s or duplicate frames from causing a tight loop.
      const delay = 1000 - (Date.now() - start);

      if (!pending && session.after === after && delay > 0) await pause(delay, signal);
    } catch (reason) {
      if (signal.aborted) return;

      const blocked = reason?.name === "QuotaExceededError" || reason?.name === "SecurityError";
      status(blocked ? "Archiviazione non disponibile" : "Riconnessione…", "retry");
      await pause(retry, signal);
      retry = Math.min(retry * 2, 30_000);
    }
  }
}

function stopListening() {
  listener?.abort();
  listener = null;
}

function resume() {
  if (!session || document.hidden || listener) return;

  checkExpiry();
  frame.hidden = !expires;

  if (!navigator.onLine) {
    status("Senza rete", "retry");
    return;
  }

  listener = new AbortController();
  const { signal } = listener;

  if (!navigator.locks) {
    void receive(signal);
    return;
  }

  // A second tab shares the credential and must wait for the first to release its poll.
  status("In attesa del collegamento");
  navigator.locks.request(storageKey, { signal }, () => {
    if (signal.aborted) return;

    restore();

    if (!signal.aborted) return receive(signal);
  }).catch(() => {
    if (!signal.aborted) void receive(signal);
  });
}

function suspend() {
  stopListening();
  frame.hidden = true;
  content.querySelector("video")?.pause();
}

function setSession(next, message = "") {
  stopListening();
  session = next;
  clearFrame();
  code.value = "";
  pairing.hidden = Boolean(session);
  byId("controls").hidden = !session;
  byId("name").textContent = session?.name ?? "";
  error.textContent = message;
  if (!session) status("Da abbinare");

  resume();
}

function forget(message) {
  setSession(null, message);

  try {
    localStorage.removeItem(storageKey);
  } catch {
    error.textContent = "Cancella i dati del sito per rimuovere l’abbinamento da questo dispositivo.";
  }
}

function restore() {
  try {
    const saved = loadSession();

    if (session === undefined || saved?.token !== session?.token) {
      setSession(saved);
      return;
    }

    if (saved?.after !== session?.after) clearFrame();

    session = saved;
    resume();
  } catch {
    forget("Impossibile leggere l’abbinamento. Consenti il salvataggio dei dati del sito.");
  }
}

code.addEventListener("paste", event => {
  const digits = event.clipboardData?.getData("text").replace(/[\s-]/g, "");

  if (!codePattern.test(digits)) return;

  event.preventDefault();
  code.value = digits;
});

pairing.addEventListener("submit", async event => {
  event.preventDefault();

  if (pair.disabled || session) return;

  if (!codePattern.test(code.value)) {
    error.textContent = "Inserisci le 8 cifre del codice.";
    code.focus();
    return;
  }

  pair.disabled = true;
  error.textContent = "";
  status("Abbinamento…");

  try {
    const { status: result, data } = await api("/api/pair", null, { code: code.value });

    if (result === 429) {
      error.textContent = "Troppi tentativi. Attendi prima di riprovare.";
      return;
    }

    if (result >= 400 && result < 500) {
      error.textContent = "Codice non valido o scaduto. Generane uno nuovo in PLAIOS.";
      code.select();
      return;
    }

    if (result !== 200 || !isCredential(data) || !isText(data.displayId, 256)) {
      throw new Error("Abbinamento non riuscito");
    }

    if (session) {
      await api("/api/unpair", data.token, {});
      return;
    }

    try {
      saveSession({ token: data.token, name: data.name });
    } catch {
      forget("Consenti i dati del sito e genera un nuovo codice in PLAIOS.");
      await api("/api/unpair", data.token, {});
      return;
    }

    setSession(session);
  } catch {
    if (!session) error.textContent = "Controlla la connessione a PLAIOS e riprova.";
  } finally {
    pair.disabled = false;

    if (!session) status("Da abbinare");
  }
});

unpair.addEventListener("click", async () => {
  if (!session || !window.confirm("Scollegare lo schermo? Servirà un nuovo codice.")) return;

  const { token } = session;
  forget("");
  pair.disabled = true;

  try {
    const reply = await api("/api/unpair", token, {});

    if (reply.status !== 204 && reply.status !== 401) {
      throw new Error("Revoca non riuscita");
    }
  } catch {
    if (!session) error.textContent = "Schermo scollegato qui. Revoca l’abbinamento anche in PLAIOS.";
  } finally {
    pair.disabled = false;
  }
});

dismiss.addEventListener("click", clearFrame);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !event.defaultPrevented && !document.fullscreenElement) clearFrame();
});

fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    status("Schermo intero non disponibile", "retry");
  }
});

document.addEventListener("fullscreenchange", () => {
  const active = Boolean(document.fullscreenElement);
  fullscreen.textContent = active ? "Esci da schermo intero" : "Schermo intero";
  fullscreen.setAttribute("aria-pressed", String(active));
});

document.addEventListener("visibilitychange", () => document.hidden ? suspend() : restore());
window.addEventListener("pagehide", suspend);
window.addEventListener("pageshow", restore);
window.addEventListener("online", resume);
window.addEventListener("offline", () => {
  stopListening();

  if (session) status("Senza rete", "retry");
});
window.addEventListener("storage", event => {
  if (event.key === storageKey || event.key === null) restore();
});

restore();
