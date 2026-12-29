import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { CapabilityExecutionContext, CapabilityManifest, MemoryEntry } from "@plaios/core/domain";
import { VoiceEcho, type VoiceEchoOptions } from "../src/index.js";

const screen: CapabilityManifest = {
  id: "video.present",
  name: "show_on_screen",
  permissions: ["display.present"],
  description: "Render visual content",
  inputSchema: {},
};

function fixture(t: TestContext, overrides: Partial<VoiceEchoOptions> = {}) {
  const cwd = mkdtempSync(join(import.meta.dirname, "echo-"));
  const calls: CapabilityExecutionContext[] = [];
  const memory: MemoryEntry[] = [];
  const tools: string[][] = [];
  const reads: string[] = [];
  const options = {
    host: "echo.invalid",
    ownerId: "test-owner",
    room: " salotto ",
    device: "echo-1",
    voice: "voice_custom",
    profile: "morbida",
    instructions: "Usa un tono pacato.",
    guestCapabilities: "*",
    cwd,
    env: {
      get(key) {
        reads.push(key);

        return "scoped-voice-key";
      },
    },
    memory: { remember: async (entry) => { memory.push(entry); } },
    capabilityDiscovery: {
      discover: async () => [screen],
      get: async () => ({
        manifest: screen,
        docs: () => "",
        uiComponents: () => [],
        execute: async (_args, context) => {
          calls.push(context);

          return { success: true, data: { delivered: true } };
        },
      }),
    },
    system2: {
      async processWithFunctions(_input, definitions) {
        tools.push(definitions.map(({ name }) => name));
        const [tool] = definitions;
        const content = { kind: "text", title: "Lista", body: "Pane" };

        if (tool) await tool.execute({ content }, { callId: "call" });

        return { type: "text", text: tool ? "Ricevuto." : "Non disponibile." };
      },
    },
    ...overrides,
  } satisfies VoiceEchoOptions;
  const echo = new VoiceEcho(options);
  const original = globalThis.WebSocket;
  const sent: Record<string, unknown>[] = [];
  let socket!: Socket;

  class Socket {
    static OPEN = 1;
    readyState = 1;
    onopen!: () => void;
    onmessage!: (message: { data: string }) => void;

    constructor(_url: string, readonly options: { headers: { authorization: string } }) {
      socket = this;
    }

    send(data: string) {
      sent.push(JSON.parse(data) as Record<string, unknown>);
    }

    emit(type: string, event: object = {}) {
      this.onmessage({ data: JSON.stringify({ type, ...event }) });
    }

    close() {
      this.readyState = 3;
    }
  }

  globalThis.WebSocket = Socket as unknown as typeof WebSocket;

  t.after(async () => {
    await echo.stop();
    socket?.emit("session.closed");
    globalThis.WebSocket = original;
    rmSync(cwd, { recursive: true, force: true });
  });

  // Exercise the real transport handlers with synthetic PCM and a local stand-in for the ONNX model.
  echo["embed"] = (samples) => samples[0]! > 0.3 ? new Float32Array([1, 0]) : new Float32Array([0, 1]);
  echo["store"].profile = { print: [1, 0], enrolledAt: new Date().toISOString() };
  echo["receive"]({ type: "run-pipeline", data: {}, payload: Buffer.alloc(0) });
  socket.onopen();
  socket.emit("session.started");

  async function speak(id: string, text: string, owner: boolean, start: number) {
    const pcm = Buffer.alloc(32_000 * 3, owner ? 100 : 10);

    echo["receive"]({ type: "audio-chunk", data: {}, payload: pcm });
    socket.emit("session.input_transcript.delta", {
      delta: text,
      start_ms: start + 1500,
      end_ms: start + 2800,
    });
    socket.emit("session.delegation.created", {
      delegation: { id, ownerId: "spoof", room: "other", text: "spoof" },
    });

    await delay(300);
  }

  return { echo, socket, reads, tools, speak, calls, memory, sent };
}

test("synthetic microphone → owner screen → guest → owner-only history in one live conversation", async (t) => {
  const { echo, socket, reads, speak, calls, memory, sent, tools } = fixture(t);
  const text = "Mostrami la lista sulla TV";
  const status = await echo.microfrontendData().status();

  assert.deepEqual(reads, ["OPENAI_API_KEY"]);
  assert.equal(socket.options.headers.authorization, "Bearer scoped-voice-key");
  assert.doesNotMatch(JSON.stringify(status), /scoped-voice-key|test-owner/);
  assert.equal(status.capabilities[0]!.ownerOnly, true);
  assert.equal(status.ownerConfigured, true);
  assert.equal(status.room, "salotto");
  assert.match(JSON.stringify(sent[0]), /voice_custom/);
  assert.match(JSON.stringify(sent[0]), /Usa un tono pacato/);

  await speak("one", text, true, 0);
  socket.emit("session.output_transcript.delta", { delta: "Ricevuto." });
  await speak("two", "Mostrami un segreto sulla TV", false, 3000);
  socket.emit("session.output_transcript.delta", { delta: "Non disponibile." });
  socket.emit("session.closed");

  await delay(0);
  assert.deepEqual(tools, [["show_on_screen"], []]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.userId, "test-owner");
  assert.deepEqual(calls[0]!.metadata, {
    channel: "voice-echo",
    room: "salotto",
    device: "echo-1",
    originalText: text,
    guest: false,
  });
  assert.deepEqual(sent.filter(({ type }) => type === "session.commentary.append").map(({ content }) => content),
    ["Ricevuto.", "Non disponibile."]);
  assert.deepEqual(memory.map(({ content }) => content), [text, "Ricevuto."]);
  assert.ok(memory.every(({ userId, sessionId }) => userId === "test-owner" && sessionId === calls[0]!.sessionId));
});

test("a legacy userId is ignored even with a matching voice and explicit guest permission", async (t) => {
  const legacy = { userId: "legacy", ownerId: undefined, guestCapabilities: "video.present", apiKey: "custom-key" };
  const { echo, socket, reads, speak, calls, tools, memory } = fixture(t, legacy);

  assert.equal(socket.options.headers.authorization, "Bearer custom-key");
  assert.deepEqual(reads, []);
  assert.equal((await echo.microfrontendData().status()).ownerConfigured, false);

  await speak("one", "Mostrami la lista sulla TV", true, 0);
  socket.emit("session.closed");

  assert.deepEqual(tools, [[]]);
  assert.deepEqual(calls, []);
  assert.deepEqual(memory, []);
});

test("reserved identity labels, absent routing and invalid device labels fail safely", async (t) => {
  const { echo } = fixture(t, { ownerId: "guest", room: "", device: undefined });
  const status = await echo.microfrontendData().status();

  assert.equal(status.ownerConfigured, false);
  assert.equal(status.room, undefined);
  assert.equal(status.device, undefined);
  assert.throws(() => new VoiceEcho({ ...echo["options"], device: "wrong\u0000name" }), /device/);
  assert.throws(() => new VoiceEcho({ ...echo["options"], room: "x".repeat(97) }), /room/);
});

test("malformed delegations do nothing and provider errors never reach the dashboard verbatim", async (t) => {
  const { echo, socket, tools } = fixture(t);

  socket.emit("session.delegation.created");
  socket.emit("session.delegation.created", { delegation: { id: "" } });
  socket.emit("error", { error: { message: "Secret key and transcript" } });
  socket.emit("session.closed");

  assert.deepEqual(tools, []);
  assert.equal((await echo.microfrontendData().status()).lastError, "GPT-Live reported an error");
});

test("a short interruption cannot borrow the previous speaker's voice print", async (t) => {
  const { echo, socket, tools, speak } = fixture(t);
  await speak("one", "Mostrami la lista sulla TV", true, 0);

  echo["receive"]({ type: "audio-chunk", data: {}, payload: Buffer.alloc(16_000, 10) });
  socket.emit("session.input_transcript.delta", {
    delta: "E adesso?",
    start_ms: 3050,
    end_ms: 3450,
  });
  socket.emit("session.delegation.created", { delegation: { id: "two" } });
  await delay(300);

  assert.deepEqual(tools, [["show_on_screen"], []]);
  assert.equal((await echo.microfrontendData().status()).lastVoice?.isOwner, false);
});
