import assert from "node:assert/strict";
import { test } from "node:test";
import { exchangeOffer } from "../src/connection.js";
import { VoiceLiveInput } from "../src/index.js";

const offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const answer = offer + "a=recvonly\r\n";

function peer(complete = true) {
  const events = new EventTarget();
  let remote: RTCSessionDescriptionInit | undefined;
  const pc = Object.assign(events, {
    iceGatheringState: complete ? "complete" : "gathering",
    localDescription: { type: "offer", sdp: offer },
    async createOffer() { return this.localDescription; },
    async setLocalDescription() {},
    async setRemoteDescription(value: RTCSessionDescriptionInit) { remote = value; },
  });

  return {
    pc: pc as unknown as RTCPeerConnection,
    remote: () => remote,
    finishIce() {
      pc.localDescription.sdp += "a=candidate:1\r\n";
      pc.iceGatheringState = "complete";
      events.dispatchEvent(new Event("icegatheringstatechange"));
    },
  };
}

test("a saved voice selects GPT-Live and negotiates the complete offer without disclosing credentials", async (t) => {
  let calls = 0;
  const input = new VoiceLiveInput({
    apiKey: "fake-api-key",
    ownerId: "owner",
    language: "it",
    profile: "morbida",
    voice: "voice_test",
    instructions: "Speak softly.",
    fetch: async (url, init) => {
      calls++;
      assert.equal(url, "https://api.openai.com/v1/live/sessions");
      const { session, transport } = JSON.parse(String(init?.body));
      assert.equal(session.store, false);
      assert.equal(session.model, "gpt-live-1.2");
      assert.deepEqual(transport, { type: "webrtc", sdp: offer + "a=candidate:1\r\n" });
      assert.deepEqual(session.audio, { output: { voice: { id: "voice_test" } } });
      assert.deepEqual(session.delegation, { type: "client", acknowledgement_delay_ms: 800 });

      for (const phrase of ["technical question", "thinking together", "doppio trattino", "Speak softly."]) {
        assert.ok(session.instructions.includes(phrase));
      }

      return Response.json({ transport: { sdp: answer }, id: "private", value: "private-token" });
    },
  });
  t.after(() => input.stop());
  const bridge = input.microfrontendData();
  assert.equal(bridge.voice, "custom");
  assert.doesNotMatch(JSON.stringify(bridge), /fake-api-key|voice_test|Speak softly/);
  await assert.rejects(bridge.createSession(), /WebRTC offer/);

  for (const sdp of ["", "v=000", "v=0\r\nm=video 1", offer + "a".repeat(65_536)]) {
    await assert.rejects(bridge.connectLive(sdp), /Invalid WebRTC/);
  }

  const rtc = peer(false);
  let key = "";
  const connecting = exchangeOffer(rtc.pc, bridge, "iphone", new AbortController().signal, (value) => {
    key = value;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 0);
  rtc.finishIce();
  await connecting;
  assert.equal(calls, 1);
  assert.deepEqual(rtc.remote(), { type: "answer", sdp: answer });
  assert.ok(key && !key.includes("private"));
  assert.equal(await bridge.remember(key, "user", "Ciao", 1), null);
  assert.equal(await bridge.cancel(key, 1), null);
  assert.equal(await bridge.endSession(key), null);
});

test("explicit model choices and key precedence survive both transports", async () => {
  for (const [model, live] of [
    ["gpt-live-1.2", true],
    ["gpt-live", true],
    ["gpt-realtime", false],
    ["gpt-realtime-2", false],
    ["gpt-realtime-2.1-mini", false],
    ["gpt-4o-mini-realtime-preview", false],
  ] as const) {
    const input = new VoiceLiveInput({
      model,
      apiKey: "voice-key",
      openaiApiKey: "fallback",
      env: { get: () => "env-key" },
      fetch: async (url, init) => {
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer voice-key");
        assert.equal(JSON.parse(String(init?.body)).session.model, model);
        assert.equal(url, "https://api.openai.com/v1/" + (live ? "live/sessions" : "realtime/client_secrets"));

        return Response.json({ transport: { sdp: answer }, value: "ek_short" });
      },
    });
    const bridge = input.microfrontendData();
    assert.equal(bridge.model, model);

    if (live) {
      const session = await bridge.connectLive(offer);
      assert.deepEqual(Object.keys(session).sort(), ["sdp", "sessionKey"]);
    } else {
      await assert.rejects(bridge.connectLive(offer), /not configured/);
      const session = await bridge.createSession();
      assert.deepEqual(Object.keys(session).sort(), ["clientSecret", "sessionKey"]);
      assert.equal(session.clientSecret, "ek_short");
    }

    await input.stop();
  }

  assert.throws(() => new VoiceLiveInput({ model: "text-only" }), /model/);
  assert.throws(() => new VoiceLiveInput({ apiKey: {} as string }), /strings/);
  assert.equal(new VoiceLiveInput().microfrontendData().configured, false);
  assert.equal(new VoiceLiveInput({ openaiApiKey: "fallback" }).microfrontendData().configured, true);
  const input = new VoiceLiveInput({
    env: { get: (name) => name === "OPENAI_API_KEY" ? "declared-key" : undefined },
  });
  assert.equal(input.microfrontendData().configured, true);
});

test("Realtime only sends an ephemeral secret to the browser's calls endpoint", async (t) => {
  const input = new VoiceLiveInput({
    apiKey: "long-lived-key",
    fetch: async () => Response.json({ value: "ek_short" }),
  });
  t.after(() => input.stop());
  const bridge = input.microfrontendData();
  const rtc = peer();

  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.openai.com/v1/realtime/calls");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer ek_short");
    assert.equal(init.body, offer);

    return new Response(answer);
  });

  await exchangeOffer(rtc.pc, bridge, undefined, new AbortController().signal, () => {});
  assert.deepEqual(rtc.remote(), { type: "answer", sdp: answer });
});

test("the browser rejects a mismatched Live transport without attempting a Realtime call", async (t) => {
  const rtc = peer();
  const ended: string[] = [];
  const bridge = new VoiceLiveInput({ model: "gpt-live" }).microfrontendData();
  const mismatched = {
    ...bridge,
    connectLive: async () => ({ sessionKey: "wrong-transport", clientSecret: "private" }),
    endSession: async (key: string) => {
      ended.push(key);

      return null;
    },
  } as unknown as typeof bridge;
  const network = t.mock.method(globalThis, "fetch", async () => assert.fail());

  await assert.rejects(
    exchangeOffer(rtc.pc, mismatched, undefined, new AbortController().signal, () => assert.fail()),
    /Unexpected voice session transport/,
  );
  assert.equal(network.mock.callCount(), 0);
  assert.deepEqual(ended, ["wrong-transport"]);
  assert.equal(rtc.remote(), undefined);
});

test("the browser rejects non-audio offers and answers before installing a remote track", async (t) => {
  const input = new VoiceLiveInput({
    apiKey: "test",
    fetch: async () => Response.json({ value: "ek_short" }),
  });
  t.after(() => input.stop());
  const bridge = input.microfrontendData();
  const signal = new AbortController().signal;
  const network = t.mock.method(globalThis, "fetch", async () => new Response(answer + "m=video 1"));
  const rtc = peer();
  await assert.rejects(exchangeOffer(rtc.pc, bridge, undefined, signal, () => {}), /Invalid WebRTC answer/);
  assert.equal(rtc.remote(), undefined);

  const video = peer();
  Object.assign(video.pc.localDescription!, { sdp: offer + "m=video 1" });
  await assert.rejects(exchangeOffer(video.pc, bridge, undefined, signal, () => assert.fail()), /offer unavailable/);
  assert.equal(network.mock.callCount(), 1);
});

test("provider failures, invalid answers and reflected API keys never reach the bridge", async () => {
  for (const [model, response] of [
    ["gpt-live-1.2", Response.json({ transport: { sdp: "private-data" } })],
    ["gpt-live-1.2", Response.json({ transport: { sdp: offer + "m=video 1" } })],
    ["gpt-live-1.2", new Response("private-data", { status: 401 })],
    ["gpt-realtime", Response.json({ value: "private-data" })],
    ["gpt-realtime", Response.json({ value: "sk-private-data" })],
    ["gpt-realtime", Response.json({ value: { raw: "private-data" } })],
    ["gpt-realtime", new Response("private-data")],
  ] as const) {
    const input = new VoiceLiveInput({ model, apiKey: "private-data", fetch: async () => response });
    const bridge = input.microfrontendData();
    const session = model === "gpt-realtime" ? bridge.createSession() : bridge.connectLive(offer);

    await assert.rejects(session, (error) => !String(error).includes("private-data"));
  }
});

test("cancelling while gathering ICE or waiting for the host never leaves a usable session", async (t) => {
  let started = 0;
  const input = new VoiceLiveInput({
    apiKey: "test",
    model: "gpt-live-1.2",
    fetch: async () => {
      started++;

      return Response.json({ transport: { sdp: answer } });
    },
  });
  t.after(() => input.stop());
  const bridge = input.microfrontendData();
  const gathering = peer(false);
  const abort = new AbortController();
  const offerPending = exchangeOffer(gathering.pc, bridge, undefined, abort.signal, () => assert.fail());
  await new Promise((resolve) => setImmediate(resolve));
  abort.abort();
  await assert.rejects(offerPending, /aborted/);
  gathering.finishIce();
  assert.equal(started, 0);

  const rtc = peer();
  const closing = new AbortController();
  let key = "";
  const delayed = {
    ...bridge,
    async connectLive(sdp: string) {
      const session = await bridge.connectLive(sdp);
      key = session.sessionKey;
      closing.abort();

      return session;
    },
  };
  await exchangeOffer(rtc.pc, delayed, undefined, closing.signal, () => assert.fail());
  assert.equal(started, 1);
  assert.equal(rtc.remote(), undefined);
  await assert.rejects(bridge.remember(key, "user", "Too late", 1), /expired/);
});
