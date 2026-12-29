import assert from "node:assert/strict";
import test from "node:test";

import { JevSystem1 } from "../dist/src/index.js";

test("asks Jev with the configured model", async () => {
  let body;
  const system1 = new JevSystem1({
    apiKey: "k",
    model: "jev-fast",
    fetch: async (_url, init) => {
      body = JSON.parse(init.body);
      return Response.json({ model: "jev-fast", usage: { input_tokens: 1, output_tokens: 1 }, answers: { on: { type: "noul", noul: 0.9 } } });
    },
  });
  const usage = [];
  const answers = await system1.ask({ text: "accendi" }, { on: { type: "noul", instructions: "On?" } }, {
    onUsage(report) { usage.push(report); },
  });
  assert.deepEqual(usage, [{ model: "jev-fast", calls: 1, inputTokens: 1, outputTokens: 1, estimated: false }]);
  assert.equal(system1.model, "jev-fast");
  assert.equal(body.model, "jev-fast");
  assert.equal(answers.on.noul, 0.9);
});

test("preserves zero counts, upstream model ids and missing counters", async () => {
  const meter = [];
  const source = new JevSystem1({
    apiKey: "test",
    model: "jev-latest",
    fetch: async () => Response.json({
      model: "jev-release",
      answers: { ok: { type: "noul", noul: 1 } },
      usage: { input_tokens: 0, output_tokens: -1 },
    }),
  });
  await source.ask({}, { ok: { type: "noul" } }, { onUsage: (item) => meter.push(item) });
  assert.deepEqual(meter, [{ model: "jev-release", calls: 1, inputTokens: 0, outputTokens: undefined, estimated: true }]);
});

test("a missing injected credential cannot fall through to a provider SDK default", async (t) => {
  const previous = process.env.TYPESAFE_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = previous;
  });
  process.env.TYPESAFE_API_KEY = "test-host-only";
  const source = new JevSystem1({ fetch: async () => assert.fail("Network operation without an injected key") });

  await assert.rejects(source.ask({}, { ok: { type: "noul" } }), /Missing Jev/);
});
