import assert from "node:assert/strict";
import { join } from "node:path";
import { env } from "node:process";
import { CodexProvider } from "../../dist/src/index.js";

const [, , mode, auth] = process.argv;
const values = { ...env, CODEX_HOME: join(env.HOME, "profile"), LANG: "it_IT.UTF-8" };
const provider = new CodexProvider({
  model: "test",
  persistentProcess: mode === "persistent",
  codexPathOverride: join(process.cwd(), "codex.mjs"),
  apiKey: auth === "configured" ? " from-config " : undefined,
  env: auth === "standalone" ? undefined : { get: (key) => values[key] },
});

try {
  const result = await provider.processInput("test");
  assert.equal(result.text, mode === "persistent" ? "process-turn-1" : "ok");
  console.log(JSON.stringify(provider.microfrontendData()));
} finally {
  await provider.close();
}
