import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CodexProvider } from "../dist/src/index.js";

test("reuses one Codex app-server process across requests", async () => {
  const provider = new CodexProvider({
    model: "test-model",
    workingDirectory: process.cwd(),
    codexPathOverride: fileURLToPath(new URL("./fixtures/fake-app-server.mjs", import.meta.url)),
  });

  try {
    assert.deepEqual(await provider.processInput("first"), { type: "text", text: "process-turn-1" });
    assert.deepEqual(await provider.processInput("second"), { type: "text", text: "process-turn-2" });
    assert.equal(provider.microfrontendData().persistentProcess, true);
  } finally {
    await provider.close();
  }
});

test("the persistent server reports turn deltas from repeated cumulative snapshots", async () => {
  const reports = [];
  const provider = new CodexProvider({
    model: "metered",
    codexPathOverride: fileURLToPath(new URL("./fixtures/fake-app-server.mjs", import.meta.url)),
  });
  const expected = {
    model: "resolved-model",
    inputTokens: 10,
    outputTokens: 3,
    estimated: false,
    calls: 1,
  };

  try {
    const response = await provider.processWithFunctions("test", [{
      name: "lookup",
      description: "",
      inputSchema: { type: "object" },
      execute: async () => ({ success: true, data: "ok" }),
    }], { stream: true, onUsage: (item) => reports.push(item) });

    assert.deepEqual(await Array.fromAsync(response.stream), ["ok"]);
    assert.deepEqual(reports, [expected, expected]);
  } finally {
    await provider.close();
  }
});

test("failed server turns preserve observed counts and the original error without a retry", async () => {
  const reports = [];
  const provider = new CodexProvider({
    model: "metered-failure",
    codexPathOverride: fileURLToPath(new URL("./fixtures/fake-app-server.mjs", import.meta.url)),
  });

  try {
    await assert.rejects(
      provider.processInput("test", { onUsage: (item) => reports.push(item) }),
      /private SDK failure/,
    );
    assert.deepEqual(reports, [{
      model: "resolved-model",
      inputTokens: 10,
      outputTokens: 3,
      estimated: false,
      calls: 1,
    }]);
  } finally {
    await provider.close();
  }
});
