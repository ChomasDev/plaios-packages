import assert from "node:assert/strict";
import test from "node:test";
import { JevSystem1 } from "@plaios/system1-jev";

import { parseDevices, sshArguments, SshCapability, SshJevCapability } from "../dist/src/index.js";

const context = { runId: "run-1", callId: "call-1", startedAt: new Date() };
const devices = JSON.stringify([
  {
    id: "mac-studio",
    name: "Studio Mac",
    host: "192.0.2.15",
    user: "operator",
    os: "macos",
    privateKeyPath: "/tmp/agent-os-mac",
  },
  {
    id: "linux-box",
    name: "Villa",
    host: "192.0.2.20",
    user: "agent",
    os: "linux",
    privateKeyPath: "/tmp/agent-os-linux",
  },
]);

test("parses multiple devices and hides private keys from the dashboard", async () => {
  const calls = [];
  const action = new SshCapability({
    env: { get: () => undefined },
    devices,
    ssh: async (request) => {
      calls.push(request);
      return { stdout: "ok", stderr: "", code: 0 };
    },
  });

  const data = await action.microfrontendData();

  assert.equal(action.listDevices()[0].id, "mac-studio");
  assert.equal(data.devices.length, 2);
  assert.equal(data.devices[0].name, "Studio Mac");
  assert.equal(data.devices[0].hasKey, true);
  assert.equal(JSON.stringify(data).includes("/tmp/agent-os-mac"), false);

  const listed = await action.execute({ action: "list" }, context);
  assert.equal(listed.success, true);
  if (listed.success) assert.match(listed.data.summary, /Studio Mac/);
  assert.equal(calls.length, 0);
});

test("opens a macOS app over SSH without a shell on the server", async () => {
  const calls = [];
  const action = new SshCapability({
    env: { get: () => undefined },
    devices,
    ssh: async (request) => {
      calls.push(request);
      return { stdout: "", stderr: "", code: 0 };
    },
  });

  const result = await action.execute(
    { action: "open_app", deviceId: "mac-studio", app: "Safari" },
    context,
  );
  assert.equal(result.success, true);
  assert.equal(calls[0].device.id, "mac-studio");
  assert.match(calls[0].command, /open -a 'Safari'/);
  if (result.success) assert.match(result.data.summary, /Safari/);
});

test("builds BatchMode SSH arguments with IdentitiesOnly", () => {
  const args = sshArguments(
    {
      id: "mac",
      name: "Mac",
      host: "192.0.2.15",
      user: "alex",
      port: 22,
      os: "macos",
    },
    "hostname",
    "/tmp/key",
  );
  assert.deepEqual(args.slice(0, 10), [
    "-F", "/dev/null",
    "-o", "BatchMode=yes",
    "-o", "IdentitiesOnly=yes",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=8",
  ]);
  assert.equal(args.at(-2), "alex@192.0.2.15");
  assert.equal(args.at(-1), "hostname");
});

test("Jev capability opens Safari on the named Mac", async () => {
  const calls = [];
  const action = new SshJevCapability({
    env: { get: () => undefined },
    devices,
    ssh: async (request) => {
      calls.push(request);
      return { stdout: "", stderr: "", code: 0 };
    },
    system1: new JevSystem1({ apiKey: "test", fetch: async () =>
      Response.json({
        model: "jev-latest",
        answers: {
          action: { type: "choice", choice: "open_app", probabilities: { open_app: 0.9 }, confidence: 0.8 },
          "dev:mac-studio": { type: "noul", noul: 0.94 },
          "dev:linux-box": { type: "noul", noul: 0.1 },
        },
        usage: { input_tokens: 1, output_tokens: 1 },
      }) }),
  });

  const result = await action.execute({ text: "Apri Safari sul Mac" }, context);
  assert.equal(result.success, true);
  assert.equal(calls[0].device.id, "mac-studio");
  assert.match(calls[0].command, /Safari/);
});

test("takes a macOS screenshot with an absolute screencapture path", async () => {
  const calls = [];
  const action = new SshCapability({
    env: { get: () => undefined },
    devices,
    ssh: async (request) => {
      calls.push(request);
      return { stdout: "/tmp/agent-os-screenshot.png", stderr: "", code: 0 };
    },
  });

  const result = await action.execute(
    { action: "screenshot", deviceId: "mac-studio" },
    context,
  );
  assert.equal(result.success, true);
  assert.match(calls[0].command, /\/usr\/sbin\/screencapture/);
  assert.equal(result.data.localPath, undefined);
  assert.equal(result.data.stderr, "");
});

test("copies a screenshot back to the host after capture", async () => {
  const copies = [];
  const action = new SshCapability({
    env: { get: () => undefined },
    devices,
    ssh: async () => ({ stdout: "/tmp/agent-os-screenshot.png", stderr: "", code: 0 }),
    scp: async (request) => {
      copies.push(request);
    },
  });

  const result = await action.execute(
    { action: "screenshot", deviceId: "mac-studio" },
    context,
  );
  assert.equal(result.success, true);
  assert.equal(copies[0].remotePath, "/tmp/agent-os-screenshot.png");
  assert.equal(copies[0].device.id, "mac-studio");
  if (result.success) assert.match(result.data.localPath ?? "", /agent-os-screenshot-.*\.png$/);
});

test("opens a remembered Agent OS URL on the Mac", async () => {
  const calls = [];
  const action = new SshCapability({
    env: { get: () => undefined },
    devices,
    ssh: async (request) => {
      calls.push(request);
      return { stdout: "", stderr: "", code: 0 };
    },
  });

  const result = await action.execute(
    { action: "open_url", deviceId: "mac-studio", command: "http://192.0.2.40:3100" },
    context,
  );
  assert.equal(result.success, true);
  assert.match(calls[0].command, /open 'http:\/\/192\.0\.2\.40:3100'/);
  if (result.success) assert.match(result.data.summary, /192\.0\.2\.40:3100/);
});

test("Jev capability remembers a protocol without calling SSH", async () => {
  const stored = [];
  const action = new SshJevCapability({
    env: { get: () => undefined },
    devices,
    memory: {
      async remember(entry) {
        stored.push(entry);
      },
    },
    ssh: async () => {
      throw new Error("SSH should not run while remembering a protocol");
    },
    system1: new JevSystem1({ apiKey: "test", fetch: async () => {
      throw new Error("Jev should not run while remembering a protocol");
    } }),
  });

  const result = await action.execute({
    text: 'ricorda che quando dico "protocollo agentos" devi aprire sul mac agentos che è al ip http://192.0.2.40:3100',
  }, { ...context, userId: "local" });
  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.action, "none");
    assert.match(result.data.summary, /protocollo agentos/);
    assert.match(result.data.summary, /192\.0\.2\.40:3100/);
  }
  assert.equal(stored.length, 1);
  assert.equal(stored[0].userId, "local");
  assert.equal(stored[0].id, "protocol:local:protocollo-agentos");
  assert.equal(stored[0].metadata.trigger, "protocollo agentos");
});

test("Jev capability ignores a non-remote protocol", async () => {
  const action = new SshJevCapability({
    env: { get: () => undefined },
    devices,
    memory: {
      async recall({ userId }) {
        assert.equal(userId, "local");

        return [{
          id: "protocol:protocollo-ragazza-in-casa",
          userId,
          kind: "procedural",
          metadata: {
            namespace: "protocol",
            trigger: "protocollo ragazza in casa",
            expansion: "imposta le luci del ufficio rosse",
          },
        }];
      },
    },
    ssh: async () => {
      throw new Error("SSH should not run for a lighting protocol");
    },
    system1: new JevSystem1({ apiKey: "test", fetch: async () => {
      throw new Error("Jev should not run for a non-remote protocol");
    } }),
  });

  const result = await action.execute({ text: "protocollo ragazza in casa" }, { ...context, userId: "local" });
  assert.equal(result.success, true);
  if (result.success) assert.equal(result.data.action, "none");
});

test("Jev capability expands a stored protocol and opens the URL", async () => {
  const calls = [];
  const action = new SshJevCapability({
    env: { get: () => undefined },
    devices,
    memory: {
      async recall({ userId }) {
        assert.equal(userId, "local");

        return [{
          id: "protocol:protocollo-agentos",
          userId,
          kind: "procedural",
          metadata: {
            namespace: "protocol",
            trigger: "protocollo agentos",
            expansion: "Apri http://192.0.2.40:3100 sul Mac",
            url: "http://192.0.2.40:3100",
          },
        }];
      },
    },
    ssh: async (request) => {
      calls.push(request);
      return { stdout: "", stderr: "", code: 0 };
    },
    system1: new JevSystem1({ apiKey: "test", fetch: async () => {
      throw new Error("Jev should not run for a URL protocol");
    } }),
  });

  const result = await action.execute({ text: "portocollo agentos" }, { ...context, userId: "local" });
  assert.equal(result.success, true);
  assert.equal(calls[0].device.id, "mac-studio");
  assert.match(calls[0].command, /open 'http:\/\/192\.0\.2\.40:3100'/);
});

test("reads a single device from host/user/key env fields", () => {
  const parsed = parseDevices({
    host: "192.0.2.15",
    user: "operator",
    privateKeyPath: "/tmp/key",
  });
  assert.equal(parsed[0].id, "operator-192-0-2-15");
  assert.equal(parsed[0].os, "unknown");
});

test("Jev does not save or confirm personal protocols for a guest or missing identity", async () => {
  let writes = 0;
  const action = new SshJevCapability({
    env: { get: () => undefined },
    devices,
    memory: { async remember() { writes++; } },
  });

  for (const identity of [{}, { userId: "anon" }, { userId: "local", metadata: { guest: true } }]) {
    const result = await action.execute({
      text: 'Ricorda che quando dico "inizia" devi aprire le note sul Mac',
    }, { ...context, ...identity });
    assert.equal(result.success, false);
    assert.equal(result.error.code, "IDENTITY_REQUIRED");
  }

  assert.equal(writes, 0);
});

test("Jev reports unavailable memory without confirming or dispatching a protocol", async () => {
  const action = new SshJevCapability({
    env: { get: () => undefined },
    devices,
    ssh: async () => assert.fail("No SSH during protocol registration"),
  });
  const result = await action.execute({
    text: 'Ricorda che quando dico "inizia" devi aprire le note sul Mac',
  }, { ...context, userId: "local" });

  assert.equal(result.success, false);
  assert.equal(result.error.code, "MEMORY_UNAVAILABLE");
});

test("the owner reads the computer and the exact command, and «always» covers only those", () => {
  const action = new SshCapability({ env: { get: () => undefined }, devices });
  const subject = (command, deviceId = "mac-studio") => action.approvalSubject({ action: "exec", deviceId, command, app: null, text: null, value: null });

  assert.equal(subject("rm -rf /tmp/x").preview, "mac-studio, exec rm -rf /tmp/x");
  assert.equal(subject("ls").scope.label, subject("ls").preview);
  assert.notEqual(subject("ls").scope.key, subject("ls -a").scope.key);
  assert.notEqual(subject("ls").scope.key, subject("ls", "linux-box").scope.key);
  assert.equal(action.approvalSubject({ action: "set_volume", value: 0 }).preview, "computer non indicato, set_volume 0");
  assert.equal(subject("ls").readOnly, undefined);
});
