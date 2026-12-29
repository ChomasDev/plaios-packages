import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const driver = fileURLToPath(new URL("./fixtures/environment-driver.mjs", import.meta.url));
const fakeServer = new URL("./fixtures/fake-app-server.mjs", import.meta.url);
const probe = `#!${process.execPath}
import { writeFileSync } from "node:fs";
import { env } from "node:process";
writeFileSync("child.json", JSON.stringify(env));
if (process.argv.includes("app-server")) {
  await import(${JSON.stringify(fakeServer.href)});
} else {
  process.stdin.resume();
  console.log(JSON.stringify({ type: "thread.started", thread_id: "test" }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", id: "m", text: "ok" } }));
  console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } }));
}`;

for (const mode of ["persistent", "sdk"]) {
  for (const auth of ["login", "configured", "standalone"]) {
    test(`${mode} Codex CLI receives only explicit ${auth} credentials and platform keys`, async (t) => {
      const cwd = await mkdtemp(join(tmpdir(), "plaios-codex-"));
      t.after(() => rm(cwd, { force: true, recursive: true }));
      await writeFile(join(cwd, "codex.mjs"), probe, { mode: 0o700 });
      const { stdout } = await run(process.execPath, [driver, mode, auth], {
        cwd,
        timeout: 10_000,
        env: {
          HOME: cwd, CODEX_HOME: cwd, CLAUDE_CONFIG_DIR: cwd, NODE_OPTIONS: "--no-warnings",
          CODEX_API_KEY: "ambient", OPENAI_API_KEY: "ambient", ANTHROPIC_API_KEY: "ambient",
          PLAIOS_ADMIN_TOKEN: "ambient", PLAIOS_ADMIN_PASSWORD: "ambient", UNRELATED: "ambient",
        },
      });

      const status = JSON.parse(stdout);
      assert.equal(status.credentialMode, auth === "configured" ? "api-key" : "codex-session");
      assert.doesNotMatch(stdout, /ambient|from-config/);
      const child = JSON.parse(await readFile(join(cwd, "child.json"), "utf8"));
      // CoreFoundation initializes this in a fresh macOS process, even with an empty environment.
      if (process.platform === "darwin") delete child.__CF_USER_TEXT_ENCODING;

      assert.deepEqual(child, {
        CODEX_INTERNAL_ORIGINATOR_OVERRIDE: mode === "persistent" ? "agent_os" : "codex_sdk_ts",
        ...(auth === "standalone" ? {} : { HOME: cwd, CODEX_HOME: join(cwd, "profile"), LANG: "it_IT.UTF-8" }),
        ...(auth === "configured" ? { CODEX_API_KEY: "from-config" } : {}),
      });
    });
  }
}
