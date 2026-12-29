import assert from "node:assert/strict";
import test from "node:test";
import { cliEnvironment } from "../dist/src/index.js";

test("CLI profiles read individual platform keys and only their own home", () => {
  const platform = ["HOME", "PATH", "TMPDIR", "USER", "SHELL", "LANG", "USERPROFILE", "SYSTEMROOT", "TEMP", "TMP"];

  for (const profile of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) {
    const calls = [];
    const env = {
      get(key) {
        calls.push(key);
        return "platform-" + key;
      },
      getAll() { assert.fail("environment enumeration is forbidden"); },
    };
    const expected = [...platform, profile];
    assert.deepEqual(cliEnvironment(profile, env), Object.fromEntries(expected.map((key) => [key, "platform-" + key])));
    assert.deepEqual(calls, expected);
  }
});

test("standalone CLIs always get an environment object, even without usable keys", () => {
  assert.deepEqual(cliEnvironment("CODEX_HOME"), {});
  const values = { HOME: "", PATH: "bad\0path", LANG: "  ", USER: 12, CLAUDE_CONFIG_DIR: "/with space" };
  assert.deepEqual(cliEnvironment("CLAUDE_CONFIG_DIR", { get: (key) => values[key] }), {
    CLAUDE_CONFIG_DIR: "/with space",
  });
});

test("a JavaScript caller cannot request an arbitrary key as a CLI profile", () => {
  const source = { get() { assert.fail("unexpected lookup"); } };
  assert.throws(() => cliEnvironment("PLAIOS_ADMIN_TOKEN", source), /Unsupported CLI profile/);
});
