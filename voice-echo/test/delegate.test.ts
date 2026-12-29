import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AIExecutableFunctionDefinition,
  Capability,
  CapabilityCatalog,
  CapabilityExecutionContext,
  CapabilityManifest,
  CapabilityResult,
} from "@plaios/core/domain";
import { runDelegate, sentences, type DelegateRequest } from "../src/delegate.js";

const VIDEO = "alternate.display";
const IDS = ["home-assistant.control", "cli.run", "memory.retrieval", VIDEO];
const manifests: CapabilityManifest[] = IDS.map((id) => ({
  id,
  name: id === VIDEO ? "alternate_screen" : id,
  permissions: id === VIDEO ? ["display.present"] : [],
  description: "",
  inputSchema: {},
}));

function catalog(execute: Capability["execute"] = async () => ({ success: true, data: null })): CapabilityCatalog {
  return {
    discover: async () => manifests,
    get: async (id) => {
      const manifest = manifests.find((item) => item.id === id);

      if (manifest) return { manifest, execute, docs: () => "", uiComponents: () => [] };
    },
  };
}

function request(
  run: (tools: readonly AIExecutableFunctionDefinition[]) => Promise<void>,
  overrides: Partial<DelegateRequest> = {},
): DelegateRequest {
  return {
    system2: {
      processWithFunctions: async (_input, tools, options) => {
        assert.equal(options?.stream, true);
        await run(tools);

        return { type: "text", text: "Fatto." };
      },
    },
    discovery: catalog(),
    allowed: ["*"],
    blockedDomains: [],
    ownerId: "owner",
    text: "Mostrami il grafico sulla TV",
    conversation: "",
    language: "it",
    sessionId: "test",
    signal: new AbortController().signal,
    onText: () => undefined,
    ...overrides,
  };
}

test("a guest only receives guest tools, never a screen even with an explicit grant or wildcard", async () => {
  assert.deepEqual(await toolsOffered(["home-assistant.control"], false), ["home-assistant.control"]);
  assert.deepEqual(await toolsOffered([], false), []);
  assert.deepEqual(await toolsOffered([VIDEO], false), []);
  assert.deepEqual(await toolsOffered(["*"], false), IDS.slice(0, -1));
});

test("the owner gets everything with *, or only the chosen tools", async () => {
  assert.deepEqual(await toolsOffered(["*"], true), manifests.map(({ name }) => name));
  assert.deepEqual(await toolsOffered(["cli.run"], true), ["cli.run"]);
});

test("a guest cannot reach a lock even with the home tool", async () => {
  const unlock = { entityId: "lock.porta_ingresso", action: "unlock" };
  const light = { entityId: "light.cucina", action: "turn_on" };

  assert.equal(await callHomeTool(unlock, ["lock", "cover"]), "OWNER_ONLY");
  assert.equal(await callHomeTool(light, ["lock", "cover"]), "done");
  assert.equal(await callHomeTool(unlock, []), "done");
});

test("the tool receives the original transcript and configured route, never model-supplied identity", async () => {
  const calls: CapabilityExecutionContext[] = [];
  const controller = new AbortController();
  const modelController = new AbortController();
  const text = "Mostrami il grafico sulla TV";
  const spoken: string[] = [];

  await runDelegate(request(async ([tool]) => {
    await tool!.execute({
      userId: "spoof",
      metadata: { channel: "voice-live", originalText: "changed", room: "cucina" },
    }, { callId: "call", signal: modelController.signal });

    const context = calls[0]!;
    assert.equal(context.userId, "owner");
    assert.equal(context.sessionId, "test");
    assert.deepEqual(context.metadata, {
      channel: "voice-echo",
      originalText: text,
      guest: false,
      device: "echo",
      room: "sala",
    });
    modelController.abort();
    assert.equal(context.signal?.aborted, true);
  }, {
    discovery: catalog(async (_args, context) => {
      calls.push(context);

      return { success: true, data: { delivered: true } };
    }),
    signal: controller.signal,
    allowed: [VIDEO],
    room: "sala",
    device: "echo",
    onText: (text) => spoken.push(text),
  }));

  assert.deepEqual(spoken, ["Fatto."]);
});

test("a guest tool receives no owner identity or private route", async () => {
  let context: CapabilityExecutionContext | undefined;

  await runDelegate(request(async ([tool]) => {
    await tool!.execute({ ownerId: "owner" }, { callId: "guest" });
  }, {
    ownerId: undefined,
    room: "sala",
    device: "echo",
    allowed: ["home-assistant.control"],
    discovery: catalog(async (_args, current) => {
      context = current;

      return { success: true, data: null };
    }),
  }));

  assert.equal(context?.userId, undefined);
  assert.equal(Object.hasOwn(context!, "userId"), false);
  assert.deepEqual(context?.metadata, {
    channel: "voice-echo",
    guest: true,
    originalText: "Mostrami il grafico sulla TV",
  });
});

for (const [code, answer] of [
  ["APPROVAL_REQUIRED", /Main/],
  ["APPROVAL_DENIED", /autorizzat/],
  ["ACK_TIMEOUT", /conferma/],
] as const) {
  test(`${code} prevents automatic retries and false success, including parallel calls`, async () => {
    const spoken: string[] = [];
    let calls = 0;

    await runDelegate(request(async ([tool]) => {
      const invoke = async () => tool!.execute({}, { callId: "call" }) as Promise<CapabilityResult>;
      const results = await Promise.all([invoke(), invoke()]);

      for (const result of [...results, await invoke()]) {
        assert.equal(result.success, false);
        assert.doesNotMatch(JSON.stringify(result), /secret/);
      }
    }, {
      discovery: catalog(async () => {
        calls++;

        return { success: false, error: { code, message: "secret", details: { approvalId: "secret" } } };
      }),
      allowed: [code === "ACK_TIMEOUT" ? VIDEO : "cli.run"],
      onText: (text) => spoken.push(text),
    }));

    assert.equal(calls, 1);
    assert.equal(spoken.length, 1);
    assert.match(spoken[0]!, answer);
    assert.doesNotMatch(spoken[0]!, /Fatto|secret/);
  });
}

test("cancellation during execution reaches the tool even with a provider signal, and suppresses late replies", async () => {
  const controller = new AbortController();
  const provider = new AbortController();
  const spoken: string[] = [];
  let toolSignal: AbortSignal | undefined;
  const run = runDelegate(request(async ([tool]) => {
    await tool!.execute({}, { callId: "call", signal: provider.signal });
  }, {
    discovery: catalog(async (_args, context) => {
      toolSignal = context.signal;
      controller.abort();

      return { success: true, data: null };
    }),
    signal: controller.signal,
    onText: (text) => spoken.push(text),
  }));

  await assert.rejects(run, { name: "AbortError" });
  assert.equal(toolSignal?.aborted, true);
  assert.deepEqual(spoken, []);
});

test("a stale model callback cannot operate a tool after its turn", async () => {
  let stale!: AIExecutableFunctionDefinition;
  let calls = 0;

  await runDelegate(request(async ([tool]) => {
    stale = tool!;
  }, {
    discovery: catalog(async () => {
      calls++;

      return { success: true, data: null };
    }),
  }));

  await assert.rejects(async () => stale.execute({}, { callId: "late" }), { name: "AbortError" });
  assert.equal(calls, 0);
});

test("answers are cut at sentence ends and nothing is lost", async () => {
  const text = "Sì. La luce della cucina è accesa da dieci minuti. Vuoi altro? Dimmi pure";
  const pieces: string[] = [];

  for await (const piece of sentences(characters(text))) pieces.push(piece);

  assert.equal(pieces.join(" "), text);
  assert.equal(pieces[0], "Sì. La luce della cucina è accesa da dieci minuti.");
});

async function toolsOffered(allowed: string[], isOwner: boolean): Promise<string[]> {
  const names: string[] = [];

  await runDelegate(request(async (tools) => {
    names.push(...tools.map(({ name }) => name));
  }, { allowed, ownerId: isOwner ? "owner" : undefined }));

  return names;
}

async function callHomeTool(arguments_: unknown, blockedDomains: string[]): Promise<string> {
  let outcome = "";

  await runDelegate(request(async ([tool]) => {
    const result = await tool!.execute(arguments_, { callId: "call" }) as CapabilityResult;
    outcome = result.success ? "done" : result.error.code;
  }, {
    ownerId: undefined,
    allowed: ["home-assistant.control"],
    blockedDomains,
  }));

  return outcome;
}

async function* characters(text: string): AsyncGenerator<string> {
  yield* text;
}
