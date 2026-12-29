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
const probe = `#!${process.execPath}
const { writeFileSync } = require("node:fs");
const { env } = require("node:process");
const { createInterface } = require("node:readline");
writeFileSync("child.json", JSON.stringify(env));
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    const response = { subtype: "success", request_id: message.request_id, response: {} };
    console.log(JSON.stringify({ type: "control_response", response }));
  }
  if (message.type === "user") {
    console.log(JSON.stringify({
      type: "result", subtype: "success", result: "ok", is_error: false, num_turns: 1,
      usage: { input_tokens: 1, output_tokens: 1 }, session_id: "fixture",
    }));
  }
});`;

for (const auth of ["login", "configured", "standalone"]) {
  test(`Claude SDK starts a CLI with only explicit ${auth} credentials and platform keys`, async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), "plaios-claude-"));
    t.after(() => rm(cwd, { force: true, recursive: true }));
    await writeFile(join(cwd, "claude"), probe, { mode: 0o700 });
    const { stdout } = await run(process.execPath, [driver, auth], {
      cwd,
      timeout: 10_000,
      env: {
        HOME: cwd, CLAUDE_CONFIG_DIR: cwd, CODEX_HOME: cwd, NODE_OPTIONS: "--no-warnings",
        ANTHROPIC_API_KEY: "ambient", ANTHROPIC_AUTH_TOKEN: "ambient", CLAUDE_CODE_OAUTH_TOKEN: "ambient",
        OPENAI_API_KEY: "ambient", CODEX_API_KEY: "ambient", PLAIOS_ADMIN_TOKEN: "ambient",
        PLAIOS_ADMIN_PASSWORD: "ambient", UNRELATED: "ambient",
      },
    });

    const status = JSON.parse(stdout);
    assert.equal(status.credentialMode, auth === "configured" ? "api-key" : "claude-code-session");
    assert.doesNotMatch(stdout, /ambient|from-config/);
    const child = JSON.parse(await readFile(join(cwd, "child.json"), "utf8"));
    // CoreFoundation initializes this in a fresh macOS process, even with an empty environment.
    if (process.platform === "darwin") delete child.__CF_USER_TEXT_ENCODING;

    assert.match(child.CLAUDE_AGENT_SDK_VERSION, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(child, {
      CLAUDE_AGENT_SDK_VERSION: child.CLAUDE_AGENT_SDK_VERSION,
      CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
      CLAUDE_CODE_SDK_READS_SESSION_STATE: "1",
      ...(auth === "standalone" ? {} : { HOME: cwd, CLAUDE_CONFIG_DIR: join(cwd, "profile"), LANG: "it_IT.UTF-8" }),
      ...(auth === "configured" ? { ANTHROPIC_API_KEY: "from-config" } : {}),
    });
  });
}
