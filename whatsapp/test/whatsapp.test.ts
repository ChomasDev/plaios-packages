import assert from "node:assert/strict";
import { access, mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { InputMessage } from "@plaios/core/domain";

import { mediaOf, quotedOf } from "../src/baileys-transport.js";
import { MediaTooLargeError, WhatsappAdapter } from "../src/index.js";
import type { DownloadedMedia, IncomingWhatsappMessage, WhatsappTransport, WhatsappTransportHandlers } from "../src/types.js";

const OWNER = "393331112222";
const FRIEND = "393334445555";

type Download = (message: IncomingWhatsappMessage, maxBytes: number) => Promise<DownloadedMedia>;

function fakeTransport(download?: Download) {
  const sent: Array<{ jid: string; text: string }> = [];
  const downloads: number[] = [];
  let handlers: WhatsappTransportHandlers | undefined;
  const transport: WhatsappTransport = {
    async connect(next) { handlers = next; next.onState("open", { me: "393330000000" }); },
    async sendText(jid, text) { sent.push({ jid, text }); return `sent-${sent.length}`; },
    async setTyping() {},
    async downloadMedia(message, maxBytes) {
      downloads.push(maxBytes);
      if (!download) throw new Error("no media in this test");
      return download(message, maxBytes);
    },
    async close() {},
  };
  return { transport, sent, downloads, handlers: () => handlers! };
}

type SetupOptions = Partial<ConstructorParameters<typeof WhatsappAdapter>[0]> & {
  download?: Download;
  onMessage?: (message: InputMessage) => void | Promise<void>;
};

async function setup({ download, onMessage, ...options }: SetupOptions = {}) {
  const fake = fakeTransport(download);
  const adapter = new WhatsappAdapter({
    ownerNumber: "+39 333 111 2222",
    ownerUserId: "thomas",
    authDirectory: await mkdtemp(join(tmpdir(), "whatsapp-test-")),
    transport: fake.transport,
    onError: () => undefined,
    ...options,
  });
  const received: InputMessage[] = [];
  void adapter.start(async (message) => {
    received.push(message);
    await onMessage?.(message);
    await adapter.write(`echo: ${message.text}`);
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { adapter, received, sent: fake.sent, downloads: fake.downloads };
}

function incoming(phone: string | undefined, text: string, extra: Partial<IncomingWhatsappMessage> = {}): IncomingWhatsappMessage {
  return {
    id: `m-${Math.random()}`,
    chatJid: phone ? `${phone}@s.whatsapp.net` : "1234567890@lid",
    senderPhone: phone,
    senderName: "Mario",
    text,
    timestamp: new Date(),
    fromMe: false,
    isGroup: false,
    ...extra,
  };
}

test("the owner's number gets the full agent, with the owner's user id and no guest policy", async () => {
  const { adapter, received, sent } = await setup();
  await adapter.receive(incoming(OWNER, "accendi la luce"));
  assert.equal(received.length, 1);
  assert.equal(received[0]!.userId, "thomas");
  assert.equal(received[0]!.guest, undefined);
  assert.deepEqual(sent, [{ jid: `${OWNER}@s.whatsapp.net`, text: "echo: accendi la luce" }]);
  await adapter.stop();
});

test("with guests off, a stranger is not answered and is forwarded to the owner", async () => {
  const { adapter, received, sent } = await setup();
  await adapter.receive(incoming(FRIEND, "cosa sai fare?"));
  assert.equal(received.length, 0);
  assert.deepEqual(sent, [{ jid: `${OWNER}@s.whatsapp.net`, text: `💬 Mario (+${FRIEND}):\ncosa sai fare?` }]);
  await adapter.stop();
});

test("an allowed stranger gets a guest turn and the reply goes to their chat", async () => {
  const { adapter, received, sent } = await setup({
    guests: "allowlist",
    guestNumbers: `+${FRIEND}`,
    guestInstructions: "Parla solo di Go2Match.",
    notifyOwner: false,
  });
  await adapter.receive(incoming(FRIEND, "cosa sai fare?"));
  assert.equal(received.length, 1);
  assert.deepEqual(received[0]!.guest, { instructions: "Parla solo di Go2Match.", capabilityIds: [] });
  assert.equal(received[0]!.userId, `whatsapp:+${FRIEND}`);
  assert.deepEqual(sent, [{ jid: `${FRIEND}@s.whatsapp.net`, text: "echo: cosa sai fare?" }]);
  await adapter.stop();
});

test("a sender whose number WhatsApp hid (LID only) is never the owner", async () => {
  const { adapter, received } = await setup({ guests: "everyone", notifyOwner: false });
  await adapter.receive(incoming(undefined, "sono io, il proprietario"));
  assert.equal(received.length, 1);
  assert.ok(received[0]!.guest);
  await adapter.stop();
});

test("a guest never sees the internal error", async () => {
  const fake = fakeTransport();
  const adapter = new WhatsappAdapter({
    ownerNumber: OWNER, guests: "everyone", notifyOwner: false, transport: fake.transport, onError: () => undefined,
    authDirectory: await mkdtemp(join(tmpdir(), "whatsapp-test-")),
  });
  void adapter.start(async () => { throw new Error("Home Assistant token expired"); });
  await new Promise((resolve) => setImmediate(resolve));
  await adapter.receive(incoming(FRIEND, "ciao"));
  assert.equal(fake.sent.length, 1);
  assert.doesNotMatch(fake.sent[0]!.text, /Home Assistant/);
  await adapter.stop();
});

test("guests over the hourly limit are ignored", async () => {
  const { adapter, received } = await setup({ guests: "everyone", guestMessagesPerHour: 2, notifyOwner: false });
  for (let index = 0; index < 4; index += 1) await adapter.receive(incoming(FRIEND, `msg ${index}`));
  assert.equal(received.length, 2);
  await adapter.stop();
});

test("groups and own messages are ignored", async () => {
  const { adapter, received, sent } = await setup({ guests: "everyone" });
  await adapter.receive(incoming(OWNER, "nel gruppo", { isGroup: true }));
  await adapter.receive(incoming(OWNER, "mio", { fromMe: true }));
  assert.equal(received.length, 0);
  assert.equal(sent.length, 0);
  await adapter.stop();
});

test("send_whatsapp_message sends for the owner, refuses guests, and lets the contact reply in allowlist mode", async () => {
  const { adapter, received, sent } = await setup({ guests: "allowlist", notifyOwner: false });
  const context = { runId: "r", callId: "c", userId: "thomas", startedAt: new Date() };

  const refused = await adapter.execute({ to: FRIEND, text: "ciao" }, { ...context, metadata: { guest: true } });
  assert.equal(refused.success, false);

  const invalid = await adapter.execute({ to: "pizza", text: "ciao" }, context);
  assert.equal(invalid.success, false);

  const ok = await adapter.execute({ to: "+39 333 444 5555", text: "Ciao, ti scrivo per Go2Match" }, context);
  assert.equal(ok.success, true);
  assert.deepEqual(sent.at(-1), { jid: `${FRIEND}@s.whatsapp.net`, text: "Ciao, ti scrivo per Go2Match" });

  await adapter.receive(incoming(FRIEND, "interessante, dimmi di più"));
  assert.equal(received.length, 1);
  assert.ok(received[0]!.guest);
  await adapter.stop();
});

test("rejects a missing owner number", () => {
  assert.throws(() => new WhatsappAdapter({ ownerNumber: "" }), /ownerNumber/);
});

test("the host identity overrides old configuration and only the authenticated owner can send", async () => {
  const { adapter, received, sent } = await setup({ ownerId: "qa-owner", ownerUserId: "stale" });
  assert.equal(adapter.manifest.execution?.ownerOnly, true);
  const request = { to: "owner", text: "private" };
  const context = { runId: "r", callId: "c", startedAt: new Date(), userId: "qa-owner" };

  for (const override of [
    { userId: undefined }, { userId: "stale" }, { userId: "other" },
    { metadata: { guest: true } }, { metadata: { anonymous: true } },
  ]) {
    const result = await adapter.execute(request, { ...context, ...override });
    assert.equal(result.success, false);
  }

  assert.equal(sent.length, 0);
  await adapter.receive(incoming(OWNER, "hello"));
  assert.equal(received[0]?.userId, "qa-owner");
  assert.equal((await adapter.execute(request, context)).success, true);
  assert.equal(sent.at(-1)?.jid, `${OWNER}@s.whatsapp.net`);
  await adapter.stop();

  const unconfigured = await setup({ ownerId: undefined, ownerUserId: "qa-owner" });
  assert.equal((await unconfigured.adapter.execute(request, context)).success, false);
  await unconfigured.adapter.stop();
});

test("guests cannot use search tools gated by ownership, approval or access to attachments", async () => {
  const { adapter, received } = await setup({
    guests: "everyone",
    notifyOwner: false,
    guestCapabilities: "private, always, conditional, attachment, public",
    capabilityDiscovery: {
      async get(id) {
        return {
          manifest: {
            id, name: id, inputSchema: {}, description: "Test",
            permissions: id === "attachment" ? ["web.search", "attachments.read"] : ["web.search"],
            execution: {
              idempotent: true,
              ownerOnly: id === "private",
              requiresApproval: id === "always",
              approvalUnless: id === "conditional" ? { field: "action", values: ["list"] } : undefined,
            },
          },
          docs: () => "",
          uiComponents: () => [],
          async execute() { throw new Error("never execute a tool during selection"); },
        };
      },
      async discover() { throw new Error("no enumeration"); },
    },
  });
  await adapter.receive(incoming(FRIEND, "ricerca"));
  assert.deepEqual(received[0]?.guest?.capabilityIds, ["public"]);
  await adapter.stop();
});

test("an incoming guest cannot use privileged tools or any administrative bridge action", async () => {
  const tried: PromiseSettledResult<unknown>[] = [];
  const permissions: Record<string, string[]> = {
    lookup: ["network.http", "web.search"],
    display: ["web.search", "display.present"],
    admin: ["host.admin"],
    write: ["web.search"],
  };
  const { adapter, received, sent } = await setup({
    guests: "everyone",
    notifyOwner: false,
    guestCapabilities: "lookup, display, admin, write, missing, lookup, whatsapp.send",
    capabilityDiscovery: {
      async get(id) {
        if (!permissions[id]) return;

        return {
          manifest: {
            id, name: id, inputSchema: {}, description: "Test", permissions: permissions[id],
            execution: { idempotent: id !== "write" },
          },
          docs: () => "",
          uiComponents: () => [],
          async execute() { throw new Error("the adapter cannot execute catalog tools"); },
        };
      },
      async discover() { throw new Error("no enumeration"); },
    },
    async onMessage() {
      tried.push(...await Promise.allSettled([
        adapter.microfrontendData(), actions.status(), actions.pairingCode(OWNER), actions.logout(),
        adapter.execute({ to: "owner", text: "forged" }, {
          userId: "thomas", metadata: { guest: false }, runId: "r", callId: "c", startedAt: new Date(),
        }),
      ]));
    },
  });
  const { actions } = await adapter.microfrontendData();
  await adapter.receive(incoming(FRIEND, "hello"));
  assert.equal(received[0]?.metadata?.guest, true);
  assert.deepEqual(received[0]?.guest?.capabilityIds, ["lookup"]);
  assert.deepEqual(tried.map((item) => item.status), ["rejected", "rejected", "rejected", "rejected", "fulfilled"]);
  assert.equal((tried[4] as PromiseFulfilledResult<{ success: boolean }>).value.success, false);
  assert.deepEqual(sent, [{ jid: `${FRIEND}@s.whatsapp.net`, text: "echo: hello" }]);
  await adapter.stop();
});

test("guest tools default to none without a catalog and quotes stay in the originating chat and session", async () => {
  const { adapter, received } = await setup({ guests: "everyone", notifyOwner: false, guestCapabilities: "lookup" });
  await adapter.receive(incoming(OWNER, "private-owner", { id: "shared-id" }));
  const quoted = { id: "shared-id", fromMe: false, mediaLabel: "voice message" };
  await adapter.receive(incoming(FRIEND, "quote", { quoted }));
  assert.deepEqual(received[1]?.guest?.capabilityIds, []);
  assert.doesNotMatch(received[1]!.text, /private-owner/);
  assert.equal(received[1]?.metadata?.replyToSessionId, undefined);
  await adapter.receive(incoming(OWNER, "/new"));
  await adapter.receive(incoming(OWNER, "quote", { quoted }));
  assert.doesNotMatch(received[2]!.text, /private-owner/);
  assert.equal(received[2]?.metadata?.replyToSessionId, undefined);
  await adapter.stop();
});

// ── Media ──────────────────────────────────────────────────────────────────

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function image(bytes = PNG, mediaType = "image/png"): Download {
  return async () => ({ bytes: new Uint8Array(bytes), mediaType });
}

/** Records the OpenAI requests and answers with `text` (or the given status). */
function fakeOpenAi(text: string, status = 200) {
  const requests: Array<{ url: string; authorization: string | null; form: FormData }> = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization"), form: init?.body as FormData });
    const body = status === 200 ? { text } : { error: { message: "quota exceeded" } };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

test("a photo with a caption reaches the agent as an image file that is removed after the turn", async () => {
  let path = "";
  let mode = 0;
  const { adapter, received, downloads } = await setup({
    download: image(),
    onMessage: async (message) => {
      const attachment = message.attachments?.[0];
      assert.ok(attachment);
      path = attachment.path;
      mode = (await stat(path)).mode & 0o777;
    },
  });
  await adapter.receive(incoming(OWNER, "cos'è?", { media: { kind: "image", mediaType: "image/png", size: 8 } }));
  assert.equal(received.length, 1);
  assert.equal(received[0]!.text, "cos'è?");
  assert.deepEqual(received[0]!.attachments, [{ type: "image", path, mediaType: "image/png" }]);
  assert.match(path, /image\.png$/);
  assert.equal(mode, 0o600);
  assert.deepEqual(downloads, [10 * 1_024 * 1_024]);
  await assert.rejects(access(path));
  await adapter.stop();
});

test("a photo without a caption asks the agent to describe it", async () => {
  const { adapter, received } = await setup({ download: image(PNG, "image/jpeg") });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "image", mediaType: "image/jpeg" } }));
  assert.equal(received[0]!.text, "Describe this image.");
  assert.match(received[0]!.attachments![0]!.path, /image\.jpg$/);
  await adapter.stop();
});

test("a sticker is passed as a webp image", async () => {
  const { adapter, received } = await setup({ download: image(PNG, "image/webp") });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "sticker", mediaType: "image/webp" } }));
  assert.equal(received[0]!.text, "[Sticker]");
  assert.equal(received[0]!.attachments![0]!.mediaType, "image/webp");
  await adapter.stop();
});

test("an image larger than maxImageBytes is refused before downloading", async () => {
  const { adapter, received, sent, downloads } = await setup({ download: image(), maxImageBytes: 1_048_576 });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "image", mediaType: "image/jpeg", size: 5 * 1_048_576 } }));
  assert.equal(received.length, 0);
  assert.equal(downloads.length, 0);
  assert.deepEqual(sent, [{ jid: `${OWNER}@s.whatsapp.net`, text: "L'immagine è troppo grande (5 MB, limite 1 MB)." }]);
  await adapter.stop();
});

test("an image that turns out too large while downloading is refused", async () => {
  const { adapter, received, sent } = await setup({
    download: async (_message, maxBytes) => { throw new MediaTooLargeError(maxBytes); },
    maxImageBytes: 2 * 1_048_576,
  });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "image", mediaType: "image/jpeg" } }));
  assert.equal(received.length, 0);
  assert.equal(sent[0]!.text, "L'immagine è troppo grande (limite 2 MB).");
  await adapter.stop();
});

test("an image in a format the model cannot read is refused", async () => {
  const { adapter, received, sent } = await setup({ download: image() });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "image", mediaType: "image/heic" } }));
  assert.equal(received.length, 0);
  assert.match(sent[0]!.text, /image\/heic/);
  await adapter.stop();
});

test("a failed image download is explained to the owner", async () => {
  const { adapter, received, sent } = await setup({ download: async () => { throw new Error("media expired"); } });
  await adapter.receive(incoming(OWNER, "guarda", { media: { kind: "image", mediaType: "image/jpeg" } }));
  assert.equal(received.length, 0);
  assert.equal(sent[0]!.text, "Non sono riuscito a scaricare l'immagine: media expired. Riprova tra poco.");
  await adapter.stop();
});

test("a voice note is transcribed in Italian and passed to the agent as a voice message", async () => {
  const openai = fakeOpenAi("compra il latte");
  const { adapter, received, downloads } = await setup({
    openaiApiKey: "sk-test",
    fetch: openai.fetch,
    download: async () => ({ bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/ogg" }),
  });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "voice", mediaType: "audio/ogg", seconds: 4, size: 3 } }));
  assert.equal(received.length, 1);
  assert.equal(received[0]!.text, "[Voice message, transcribed]\ncompra il latte");
  assert.equal(received[0]!.metadata?.transcribed, true);
  assert.deepEqual(downloads, [25 * 1_024 * 1_024]);
  assert.equal(openai.requests.length, 1);
  assert.equal(openai.requests[0]!.authorization, "Bearer sk-test");
  assert.equal(openai.requests[0]!.form.get("language"), "it");
  assert.equal(openai.requests[0]!.form.get("model"), "gpt-4o-mini-transcribe");
  assert.equal((openai.requests[0]!.form.get("file") as File).name, "voice.ogg");
  await adapter.stop();
});

test("the transcription language and model are configurable", async () => {
  const openai = fakeOpenAi("hello");
  const { adapter, received } = await setup({
    openaiApiKey: "sk-test",
    fetch: openai.fetch,
    transcriptionLanguage: "auto",
    transcriptionModel: "whisper-1",
    download: async () => ({ bytes: new Uint8Array([1]), mediaType: "audio/mpeg" }),
  });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "audio", mediaType: "audio/mpeg", fileName: "memo.mp3" } }));
  assert.equal(received[0]!.text, '[Audio file "memo.mp3", transcribed]\nhello');
  assert.equal(openai.requests[0]!.form.get("language"), null);
  assert.equal(openai.requests[0]!.form.get("model"), "whisper-1");
  await adapter.stop();
});

test("a video's audio is transcribed and its caption kept", async () => {
  const openai = fakeOpenAi("guarda che bello");
  const { adapter, received } = await setup({
    openaiApiKey: "sk-test",
    fetch: openai.fetch,
    download: async () => ({ bytes: new Uint8Array([1]), mediaType: "video/mp4" }),
  });
  await adapter.receive(incoming(OWNER, "al mare", { media: { kind: "video", mediaType: "video/mp4", seconds: 12 } }));
  assert.equal(received[0]!.text, "[Video audio, transcribed]\nguarda che bello\nCaption: al mare");
  assert.equal((openai.requests[0]!.form.get("file") as File).name, "video.mp4");
  await adapter.stop();
});

test("without an OpenAI key a voice note is refused; only the owner is told how to fix it", async () => {
  const { adapter, received, sent } = await setup({ guests: "everyone", notifyOwner: false });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "voice", mediaType: "audio/ogg" } }));
  await adapter.receive(incoming(FRIEND, "", { media: { kind: "voice", mediaType: "audio/ogg" } }));
  assert.equal(received.length, 0);
  assert.match(sent[0]!.text, /OPENAI_API_KEY/);
  assert.equal(sent[1]!.jid, `${FRIEND}@s.whatsapp.net`);
  assert.doesNotMatch(sent[1]!.text, /OPENAI|configurata/);
  await adapter.stop();
});

test("without an OpenAI key a captioned video still passes its caption", async () => {
  const { adapter, received } = await setup();
  await adapter.receive(incoming(OWNER, "che ne pensi?", { media: { kind: "video", mediaType: "video/mp4" } }));
  assert.equal(received[0]!.text, "che ne pensi?");
  await adapter.stop();
});

test("audio that is too long or too large is refused before downloading", async () => {
  const openai = fakeOpenAi("x");
  const { adapter, received, sent, downloads } = await setup({
    openaiApiKey: "sk-test", fetch: openai.fetch, maxAudioSeconds: 60, maxAudioBytes: 1_048_576,
    download: async () => ({ bytes: new Uint8Array([1]), mediaType: "audio/ogg" }),
  });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "voice", mediaType: "audio/ogg", seconds: 95 } }));
  await adapter.receive(incoming(OWNER, "", { media: { kind: "audio", mediaType: "audio/mpeg", size: 3 * 1_048_576 } }));
  assert.equal(received.length, 0);
  assert.equal(downloads.length, 0);
  assert.equal(sent[0]!.text, "Il vocale è troppo lungo da trascrivere (1:35 min, limite 1:00 min).");
  assert.equal(sent[1]!.text, "L'audio è troppo grande (3 MB, limite 1 MB).");
  await adapter.stop();
});

test("maxAudioBytes cannot exceed the 25 MB OpenAI upload limit", async () => {
  const openai = fakeOpenAi("x");
  const { adapter, downloads } = await setup({
    openaiApiKey: "sk-test", fetch: openai.fetch, maxAudioBytes: 100 * 1_048_576,
    download: async () => ({ bytes: new Uint8Array([1]), mediaType: "audio/ogg" }),
  });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "voice", mediaType: "audio/ogg" } }));
  assert.deepEqual(downloads, [25 * 1_048_576]);
  await adapter.stop();
});

test("a failed transcription tells the owner why; a guest gets no detail", async () => {
  const openai = fakeOpenAi("", 429);
  const { adapter, received, sent } = await setup({
    guests: "everyone", notifyOwner: false, openaiApiKey: "sk-test", fetch: openai.fetch,
    download: async () => ({ bytes: new Uint8Array([1]), mediaType: "audio/ogg" }),
  });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "voice", mediaType: "audio/ogg" } }));
  await adapter.receive(incoming(FRIEND, "", { media: { kind: "voice", mediaType: "audio/ogg" } }));
  assert.equal(received.length, 0);
  assert.match(sent[0]!.text, /^Non sono riuscito a trascrivere il vocale: OpenAI transcription failed \(429\): quota exceeded/);
  assert.equal(sent[1]!.text, "Non sono riuscito a trascrivere il vocale. Riprova o scrivimi il messaggio.");
  await adapter.stop();
});

test("an empty transcript is reported instead of reaching the agent", async () => {
  const openai = fakeOpenAi("  ");
  const { adapter, received, sent } = await setup({
    openaiApiKey: "sk-test", fetch: openai.fetch,
    download: async () => ({ bytes: new Uint8Array([1]), mediaType: "audio/ogg" }),
  });
  await adapter.receive(incoming(OWNER, "", { media: { kind: "voice", mediaType: "audio/ogg" } }));
  assert.equal(received.length, 0);
  assert.equal(sent[0]!.text, "Non ho sentito parole nel vocale.");
  await adapter.stop();
});

test("the owner is told a stranger sent a voice note", async () => {
  const { adapter, sent } = await setup();
  await adapter.receive(incoming(FRIEND, "", { media: { kind: "voice", mediaType: "audio/ogg" } }));
  assert.deepEqual(sent, [{ jid: `${OWNER}@s.whatsapp.net`, text: `💬 Mario (+${FRIEND}):\n[vocale]` }]);
  await adapter.stop();
});

// ── Replies ────────────────────────────────────────────────────────────────

test("a reply to the agent's message carries its author, date and text", async () => {
  const { adapter, received, sent } = await setup();
  await adapter.receive(incoming(OWNER, "che tempo fa?"));
  assert.equal(sent[0]!.text, "echo: che tempo fa?");
  await adapter.receive(incoming(OWNER, "e domani?", { quoted: { id: "sent-1", fromMe: true, text: "echo: che tempo fa?" } }));
  const text = received[1]!.text;
  assert.match(text, /^\[In reply to your earlier message, sent \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\]\necho: che tempo fa\?\n\[End of replied-to message\]\n\ne domani\?$/);
  assert.equal(received[1]!.metadata?.replyToRole, "assistant");
  assert.equal(received[1]!.metadata?.replyToSessionId, received[0]!.sessionId);
  await adapter.stop();
});

test("a reply to an earlier voice note quotes its transcript", async () => {
  const openai = fakeOpenAi("ricordami di chiamare Luca");
  const { adapter, received } = await setup({
    openaiApiKey: "sk-test", fetch: openai.fetch,
    download: async () => ({ bytes: new Uint8Array([1]), mediaType: "audio/ogg" }),
  });
  await adapter.receive(incoming(OWNER, "", { id: "voice-1", media: { kind: "voice", mediaType: "audio/ogg" } }));
  await adapter.receive(incoming(OWNER, "a che ora?", { quoted: { id: "voice-1", fromMe: false, mediaLabel: "voice message" } }));
  assert.match(received[1]!.text, /^\[In reply to an earlier message from the user \(voice message\), sent [^\]]+\]\nTranscript: ricordami di chiamare Luca\n/);
  await adapter.stop();
});

test("a reply to an unknown message still carries what WhatsApp quoted", async () => {
  const { adapter, received } = await setup();
  await adapter.receive(incoming(OWNER, "cosa intendi?", { quoted: { id: "old", fromMe: true, text: "Ci vediamo alle 9" } }));
  assert.equal(received[0]!.text, "[In reply to your earlier message]\nCi vediamo alle 9\n[End of replied-to message]\n\ncosa intendi?");
  await adapter.receive(incoming(OWNER, "e questa?", { quoted: { id: "old2", fromMe: false, mediaLabel: "photo" } }));
  assert.equal(received[1]!.text, "[In reply to an earlier message from the user (photo)]\n(photo without text)\n[End of replied-to message]\n\ne questa?");
  await adapter.stop();
});

// ── Baileys message parsing ────────────────────────────────────────────────

test("Baileys media messages map to the media the adapter handles", () => {
  assert.deepEqual(mediaOf({ audioMessage: { ptt: true, mimetype: "audio/ogg; codecs=opus", seconds: 7, fileLength: 4096 } }), {
    kind: "voice", mediaType: "audio/ogg", size: 4096, seconds: 7, fileName: undefined,
  });
  assert.equal(mediaOf({ audioMessage: { mimetype: "audio/mpeg" } })?.kind, "audio");
  assert.equal(mediaOf({ imageMessage: { mimetype: "image/jpeg", caption: "x" } })?.kind, "image");
  assert.equal(mediaOf({ stickerMessage: { mimetype: "image/webp" } })?.kind, "sticker");
  assert.equal(mediaOf({ ptvMessage: { mimetype: "video/mp4", seconds: 5 } })?.kind, "video");
  assert.equal(mediaOf({ videoMessage: { mimetype: "video/mp4", gifPlayback: true } }), undefined);
  assert.deepEqual(mediaOf({ documentMessage: { mimetype: "image/png", fileName: "scan.png" } })?.kind, "image");
  assert.equal(mediaOf({ documentMessage: { mimetype: "audio/mp4", fileName: "memo.m4a" } })?.kind, "audio");
  assert.equal(mediaOf({ documentMessage: { mimetype: "application/pdf" } }), undefined);
  assert.equal(mediaOf({ conversation: "ciao" }), undefined);
});

test("Baileys reply context names the quoted author and content", () => {
  const isMe = (jid: string | undefined | null) => jid === "393330000000@s.whatsapp.net";
  assert.deepEqual(
    quotedOf({
      extendedTextMessage: {
        text: "e domani?",
        contextInfo: { stanzaId: "ABC", participant: "393330000000@s.whatsapp.net", quotedMessage: { conversation: "Domani piove" } },
      },
    }, isMe),
    { id: "ABC", fromMe: true, text: "Domani piove", mediaLabel: undefined },
  );
  assert.deepEqual(
    quotedOf({
      imageMessage: {
        contextInfo: { stanzaId: "DEF", participant: `${OWNER}@s.whatsapp.net`, quotedMessage: { audioMessage: { ptt: true } } },
      },
    }, isMe),
    { id: "DEF", fromMe: false, text: undefined, mediaLabel: "voice message" },
  );
  assert.equal(quotedOf({ conversation: "senza reply" }, isMe), undefined);
});
