import assert from "node:assert/strict";
import { test } from "node:test";
import { microphoneToLive } from "../src/audio.js";
import { LiveSession } from "../src/live-session.js";
import { renderAnnouncement } from "../src/announcement.js";

test("the microphone stays at 16 kHz for identification, while Live receives continuous 24 kHz samples", () => {
  const pcm = Buffer.alloc(640);

  for (let i = 0; i < 320; i++) pcm.writeInt16LE(i * 3, i * 2);

  const original = Buffer.from(pcm);
  const convert = microphoneToLive();
  const continuous = microphoneToLive()(pcm);
  const fragments = [pcm.subarray(0, 6), pcm.subarray(6, 8), pcm.subarray(8)].map(convert);

  assert.deepEqual(pcm, original);
  assert.equal(continuous.length, 960);
  assert.deepEqual(Buffer.concat(fragments), continuous);

  for (let i = 2; i < 480; i++) assert.equal(continuous.readInt16LE(i * 2), 2 * i - 3);
});

test("saved and built-in voices use the appropriate wire format and each call owns the effect state", (t) => {
  class Socket {
    static OPEN = 1;
    readyState = 1;
    sent: any[] = [];
    onopen!: () => void;
    onmessage!: (message: { data: string }) => void;
    send(content: string) { this.sent.push(JSON.parse(content)); }
    close() { this.readyState = 3; }
    emit(type: string, delta?: string) { this.onmessage({ data: JSON.stringify({ type, delta }) }); }
  }

  const original = globalThis.WebSocket;
  const sockets: Socket[] = [];
  class Mock extends Socket {
    constructor() {
      super();
      sockets.push(this);
    }
  }

  globalThis.WebSocket = Mock as unknown as typeof WebSocket;
  t.after(() => { globalThis.WebSocket = original; });

  for (const voice of ["voice_check", "marin"]) {
    const heard: Buffer[] = [];
    const live = new LiveSession({
      voice, apiKey: "test", model: "gpt-live-1.2", instructions: "it",
      profile: voice === "marin" ? undefined : "morbida",
      onAudio: (pcm) => heard.push(pcm),
      onUserText() {}, onAssistantText() {}, onDelegation() {}, onUsage() {}, onClosed() {},
    });

    const socket = sockets.at(-1)!;
    live.appendAudio(Buffer.alloc(640));
    socket.onopen();
    assert.equal(socket.sent.length, 1);
    const session = socket.sent[0].session;
    assert.equal(session.store, false);
    assert.deepEqual(session.audio.output.voice, voice === "marin" ? voice : { id: voice });
    assert.equal(session.audio.format.rate, 24000);
    socket.emit("session.started");
    assert.equal(Buffer.from(socket.sent[1].audio, "base64").length, 960);
    const reply = Buffer.alloc(4800, 5);
    socket.emit("session.output_audio.delta", reply.toString("base64"));
    assert.equal(heard[0]!.length, reply.length);
    assert.equal(heard[0]!.equals(reply), voice === "marin");
    live.close();
    socket.emit("session.closed");
  }
});

test("a custom-voice announcement cannot start when cancelled or out of minutes", async () => {
  const request = {
    text: "Buonasera", model: "gpt-live-1.2", apiKey: "fake", voice: "voice_test",
    language: "it", signal: new AbortController().signal, secondsLeft: 0, onUsage() {},
  };
  await assert.rejects(renderAnnouncement(request), /minutes/);
  await assert.rejects(renderAnnouncement({ ...request, signal: AbortSignal.abort() }), /aborted/);
});
