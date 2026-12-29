import assert from "node:assert/strict";
import test from "node:test";
import type { CapabilityCatalog } from "@plaios/core/domain";
import { VoiceLiveInput, type RealtimeTool } from "../src/index.js";
import { LiveEvents } from "../src/live-events.js";
import { VoiceEvents, type VoiceOutput } from "../src/voice-events.js";
import { quickWindow, WINDOW_TOOL, windowApps, windowRequest, type WindowRequest } from "../src/window-tool.js";

const APPS = ["Automazioni", "Telecamere"];
const sdp = "v=0\r\n";
const catalog: CapabilityCatalog = { discover: async () => [], get: async () => undefined };
const silent: VoiceOutput = { push() {}, send() {}, error: (message) => assert.fail(message) };

test("a Realtime call offers the apps of the page and opens them in the browser, never through the host", async (t) => {
  let tools: RealtimeTool[] = [];
  const input = new VoiceLiveInput({
    apiKey: "test",
    ownerId: "owner",
    capabilityDiscovery: catalog,
    fetch: (async (_url: unknown, init: RequestInit) => {
      tools = JSON.parse(String(init.body)).session.tools;
      return Response.json({ value: "ek_test" });
    }) as typeof fetch,
  });
  t.after(() => input.stop());
  const bridge = input.microfrontendData();

  const { sessionKey } = await bridge.createSession(null, APPS);
  assert.deepEqual(tools.map(({ name }) => name), [WINDOW_TOOL]);
  assert.match(JSON.stringify(tools[0]!.parameters), /"enum":\["Automazioni","Telecamere"\]/);

  const opened: WindowRequest[] = [];
  const outputs: unknown[] = [];
  const events = new VoiceEvents({ ...bridge, callTool: () => assert.fail("the host has no windows") }, sessionKey, {
    ...silent,
    send: (event) => outputs.push(event),
    window: (request) => { opened.push(request); return true; },
  });
  await events.handle({ type: "input_audio_buffer.committed", item_id: "one" });
  await events.handle({ type: "response.created", response: { id: "one" } });
  await events.handle({ type: "conversation.item.input_audio_transcription.completed", item_id: "one", transcript: "Fammi vedere il garage" });
  const wanted = { action: "open", app: "Telecamere", about: "garage" };
  await events.handle({
    type: "response.done",
    response: { id: "one", status: "completed", output: [{ type: "function_call", name: WINDOW_TOOL, call_id: "one", arguments: JSON.stringify(wanted) }] },
  });

  assert.deepEqual(opened, [wanted]);
  assert.match(JSON.stringify(outputs[0]), /success\\":true/);

  await assert.rejects(bridge.createSession(null, ["bad\nname"]), /Invalid list/);
  await bridge.createSession(null, []);
  assert.deepEqual(tools, []);
});

test("GPT-Live opens a named app without a model, and lets the model open one otherwise", async (t) => {
  let asked = 0;
  const input = new VoiceLiveInput({
    model: "gpt-live-1.2",
    apiKey: "test",
    ownerId: "owner",
    capabilityDiscovery: catalog,
    fetch: async (_url, init) => {
      assert.match(String(init?.body), /Automazioni, Telecamere/);
      return Response.json({ transport: { sdp } });
    },
    system2: {
      async processWithFunctions(_text, tools, options) {
        asked += 1;
        const result = await tools[0]!.execute({ action: "open", app: "Telecamere", about: "garage" }, { callId: "one", ...options });
        assert.deepEqual(result, { success: true, data: { shown: true } });

        return { type: "text", text: "Ecco il garage." };
      },
    },
  });
  t.after(() => input.stop());
  const bridge = input.microfrontendData();
  const { sessionKey } = await bridge.connectLive(sdp, null, APPS);
  const opened: WindowRequest[] = [];
  const events = new LiveEvents(bridge, sessionKey, { ...silent, window: (request) => { opened.push(request); return true; } });

  await events.handle({ type: "session.input_transcript.delta", delta: "Apri le automazioni.", start_ms: 0, end_ms: 900 });
  await events.handle({ type: "session.delegation.created", delegation: { id: "one" }, offset_ms: 900 });
  assert.equal(asked, 0);

  await events.handle({ type: "session.input_transcript.delta", delta: "C’è qualcuno in garage?", start_ms: 9_000, end_ms: 9_900 });
  await events.handle({ type: "session.delegation.created", delegation: { id: "two" }, offset_ms: 9_900 });
  assert.equal(asked, 1);
  assert.deepEqual(opened, [{ action: "open", app: "Automazioni" }, { action: "open", app: "Telecamere", about: "garage" }]);
  await events.close();
});

test("only a whole request for one known app skips the model", () => {
  assert.deepEqual(quickWindow("Ehi PLAIOS, chiudi le telecamere per favore", APPS), { action: "close", app: "Telecamere" });

  for (const text of ["Non aprire le telecamere", "Apri le telecamere e spegni la luce", "Apri il cancello", "Le telecamere"]) {
    assert.equal(quickWindow(text, APPS), undefined, text);
  }

  assert.equal(windowRequest({ action: "open", app: "Altro" }, APPS), undefined);
  assert.equal(windowRequest({ action: "delete", app: "Telecamere" }, APPS), undefined);
  assert.deepEqual(windowApps(["A", "A"]), ["A"]);
  assert.throws(() => windowApps("A"), /Invalid list/);
});
