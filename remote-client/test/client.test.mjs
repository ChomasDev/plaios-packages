import assert from "node:assert/strict";
import test from "node:test";
import { SshRemoteClient } from "../dist/src/index.js";

import { sshEnvironment } from "../dist/src/ssh.js";

test("the two transports share only the requested OpenSSH variables", () => {
  const expected = { HOME: "/private/home", PATH: "/custom/bin", SSH_AUTH_SOCK: "/private/ssh" };
  const secrets = { ...expected, PLAIOS_ADMIN_TOKEN: "private", SSH_PRIVATE_KEY: "private", NODE_OPTIONS: "private" };
  const seen = new Set();

  const result = sshEnvironment({
    get(key) {
      seen.add(key);

      return secrets[key];
    },
  });

  assert.deepEqual(result, expected);
  assert.deepEqual(seen, new Set(Object.keys(expected)));
  assert.deepEqual(sshEnvironment({ get: () => undefined }), { PATH: "/usr/bin:/bin" });
});

const context = { runId: "run", callId: "call", startedAt: new Date() };
const env = { get: () => undefined };
const device = { id: "mac", name: "Studio", host: "studio.invalid", user: "test", os: "macos" };
const input = { action: "exec", command: "hostname" };

test("paired devices and credentials stay local to each instance", async () => {
  const calls = [];
  const ssh = async (request) => {
    calls.push(request);
    return { stdout: request.device.host, stderr: "", code: 0 };
  };
  const settings = {
    SSH_HOST: "desk.invalid",
    SSH_USER: "local",
    SSH_PORT: "2222",
    SSH_DEVICE_ID: "mac",
    SSH_DEVICE_NAME: "Desk",
    SSH_OS: "darwin",
    SSH_PRIVATE_KEY: "test-key",
  };
  const first = new SshRemoteClient({ env: { get: (name) => settings[name] }, ssh });
  const second = new SshRemoteClient({
    env,
    devices: [{ ...device, privateKeyPath: "/tmp/test-key" }],
    ssh,
  });

  const listed = first.listDevices();

  assert.deepEqual(listed, [{ id: "mac", name: "Desk", os: "macos" }]);
  listed[0].id = "changed";
  assert.deepEqual(second.listDevices(), [{ id: "mac", name: "Studio", os: "macos" }]);
  assert.equal(calls.length, 0);

  const desk = await first.execute({ ...input, deviceId: "mac" }, context);
  const studio = await second.execute({ ...input, deviceId: " STUDIO " }, context);

  assert.equal(desk.data.stdout, "desk.invalid");
  assert.equal(studio.data.stdout, "studio.invalid");
  assert.equal(calls[0].device.port, 2222);
  assert.equal(calls[0].device.privateKey, "test-key");
  assert.equal(calls[1].device.privateKeyPath, "/tmp/test-key");
  assert.equal(calls[0].timeoutMs, 15_000);
  assert.equal(calls[0].maxOutputBytes, 65_536);
  assert.doesNotMatch(JSON.stringify([desk, studio]), /test-key/);
});

test("invalid or ambiguous commands fail before the transport is called", async () => {
  let calls = 0;
  const ssh = async () => { calls += 1; };
  const empty = new SshRemoteClient({ env, ssh });
  const client = new SshRemoteClient({
    env,
    devices: [device, { ...device, id: "other", name: "Other", privateKey: "test-key" }],
    ssh,
  });

  assert.equal((await empty.execute(input, context)).error.code, "NO_DEVICES");

  for (const [command, code] of [
    [input, "DEVICE_NOT_FOUND"],
    [{ ...input, deviceId: "unpaired" }, "DEVICE_NOT_FOUND"],
    [{ ...input, deviceId: "mac" }, "MISSING_KEY"],
    [{ action: "open_url", command: " ", deviceId: "other" }, "VALIDATION_ERROR"],
  ]) {
    const result = await client.execute(command, context);

    assert.equal(result.error.code, code);
    assert.equal(result.error.retryable, false);
  }

  assert.equal(calls, 0);
});

test("distinguishes a non-zero command exit from transport errors", async () => {
  const client = new SshRemoteClient({
    env,
    devices: [{ ...device, privateKey: "test-key" }],
    maxOutputBytes: 1024,
    ssh: async ({ command }) => {
      if (command === "offline") throw new Error("unreachable");

      return { stdout: "", stderr: "x".repeat(1500), code: 2 };
    },
  });

  const failed = await client.execute(input, context);
  const offline = await client.execute({ ...input, command: "offline" }, context);

  assert.equal(failed.success, true);
  assert.equal(failed.data.stderr, "x".repeat(1024) + "\n…");
  assert.deepEqual(offline.error, { code: "SSH_FAILED", message: "unreachable", retryable: true });
});
