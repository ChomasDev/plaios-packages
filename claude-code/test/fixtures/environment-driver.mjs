import assert from "node:assert/strict";
import { join } from "node:path";
import { env } from "node:process";
import { ClaudeCodeProvider } from "../../dist/src/index.js";

const [, , auth] = process.argv;
// Exercise the SDK's propagation path inside this isolated host only.
let propagated = false;
globalThis[Symbol.for("opentelemetry.js.api.1")] = {
  version: "1.9.0",
  propagation: {
    inject(_context, carrier) {
      propagated = true;
      carrier.baggage = "ambient";
      carrier.anthropic_api_key = "from-trace";
    },
  },
};
const values = { ...env, CLAUDE_CONFIG_DIR: join(env.HOME, "profile"), LANG: "it_IT.UTF-8" };
const provider = new ClaudeCodeProvider({
  pathToClaudeCodeExecutable: join(process.cwd(), "claude"),
  apiKey: auth === "configured" ? " from-config " : undefined,
  env: auth === "standalone" ? undefined : { get: (key) => values[key] },
});
const result = await provider.processInput("test");
assert.equal(propagated, true);
assert.equal(result.text, "ok");
console.log(JSON.stringify(provider.microfrontendData()));
