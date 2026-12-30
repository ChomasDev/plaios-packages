import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RunCLICommandCapability } from "../dist/src/index.js";

const env = { getAll: () => ({ PATH: process.env.PATH, TELEGRAM_BOT_TOKEN: "must-not-be-forwarded" }) };
const context = { runId: "run-1", callId: "call-1", startedAt: new Date() };

test("runs safe workspace inspection without a shell", async () => {
  const action = new RunCLICommandCapability({ env, cwd: process.cwd(), mode: "allowlist" });
  const result = await action.execute({ command: "find", args: [".", "-maxdepth", "0"] }, context);
  assert.equal(result.success, true);
  if (result.success) assert.equal(result.data.stdout, ".");
  assert.equal(action.microfrontendData().secretEnvironmentForwarded, false);
});

test("rejects mutation, external paths, and process environment flags", async () => {
  const action = new RunCLICommandCapability({ env, cwd: process.cwd(), mode: "allowlist" });
  for (const input of [
    { command: "find", args: [".", "-delete"] },
    { command: "find", args: ["/home", "-name", "secret"] },
    { command: "ps", args: ["auxe"] },
  ]) {
    const result = await action.execute(input, context);
    assert.equal(result.success, false);
    if (!result.success) assert.equal(result.error.code, "ARGUMENT_NOT_ALLOWED");
  }
});

test("advertises the configured allowlist and still enforces it", async () => {
  const action = new RunCLICommandCapability({ env, allowedCommands: "echo,ssh", mode: "allowlist" });
  assert.match(action.manifest.inputSchema.properties.command.description, /Allowed: echo, ssh\./);
  const result = await action.execute({ command: "rm", args: ["x"] }, context);
  assert.equal(result.success, false);
  if (!result.success) assert.equal(result.error.code, "COMMAND_NOT_ALLOWED");
});

test("rejects paths hidden in option values and files0-from lists", async () => {
  const action = new RunCLICommandCapability({ env, cwd: process.cwd(), mode: "allowlist" });
  for (const input of [
    { command: "du", args: ["--files0-from=/etc/shadow"] },
    { command: "du", args: ["--files0-from=.env"] },
    { command: "find", args: ["-files0-from", ".env"] },
    { command: "ls", args: ["--directory=../.."] },
  ]) {
    const result = await action.execute(input, context);
    assert.equal(result.success, false, JSON.stringify(input));
    if (!result.success) assert.equal(result.error.code, "ARGUMENT_NOT_ALLOWED");
  }
});

test("describes only the allowlist to the model", () => {
  const action = new RunCLICommandCapability({ env, mode: "allowlist" });
  assert.doesNotMatch(action.manifest.description, /any CLI command|ssh/i);
});

test("the default only accepts allowlisted commands", async () => {
  const action = new RunCLICommandCapability({ env, cwd: process.cwd() });
  const result = await action.execute({ command: "sh", args: [] }, context);

  assert.equal(action.microfrontendData().mode, "allowlist");
  assert.equal(result.error.code, "COMMAND_NOT_ALLOWED");
});

test("explicit full mode runs any command and shells", async () => {
  const action = new RunCLICommandCapability({ env, cwd: process.cwd(), mode: "full" });
  assert.equal(action.microfrontendData().mode, "full");
  const result = await action.execute({ command: "sh", args: ["-c", "echo $TELEGRAM_BOT_TOKEN-ok | tr a-z A-Z"] }, context);
  assert.equal(result.success, true);
  if (result.success) assert.equal(result.data.stdout, "-OK");
  assert.equal((await action.execute({ command: "ls", args: ["/"] }, context)).success, true);
});

test("read-only mode reads any path but refuses changes and secret files", async () => {
  const action = new RunCLICommandCapability({ env, cwd: process.cwd(), mode: "read-only" });
  assert.equal((await action.execute({ command: "ls", args: ["/"] }, context)).success, true);
  // -o fields with an "e" (pmem) are not the environment flag; the platform's ps may still reject --sort.
  assert.notEqual((await action.execute({ command: "ps", args: ["-A", "-o", "pid,psr,pcpu,pmem,comm", "--sort=-pcpu"] }, context)).error?.code, "ARGUMENT_NOT_ALLOWED");
  for (const [input, code] of [
    [{ command: "rm", args: ["x"] }, "COMMAND_NOT_ALLOWED"],
    [{ command: "systemctl", args: ["restart", "nginx"] }, "ARGUMENT_NOT_ALLOWED"],
    [{ command: "docker", args: ["rm", "-f", "x"] }, "ARGUMENT_NOT_ALLOWED"],
    [{ command: "cat", args: [".env"] }, "ARGUMENT_NOT_ALLOWED"],
    [{ command: "cat", args: ["/home/u/.ssh/id_ed25519"] }, "ARGUMENT_NOT_ALLOWED"],
    [{ command: "find", args: ["/", "-delete"] }, "ARGUMENT_NOT_ALLOWED"],
    [{ command: "ps", args: ["auxe"] }, "ARGUMENT_NOT_ALLOWED"],
  ]) {
    const result = await action.execute(input, context);
    assert.equal(result.success, false, JSON.stringify(input));
    if (!result.success) assert.equal(result.error.code, code, JSON.stringify(input));
  }
  assert.equal((await action.execute({ command: "docker", args: ["ps", "-a"] }, context)).error?.code === "ARGUMENT_NOT_ALLOWED", false);
});

test("a command that failed is an answer the agent can work with", async () => {
  const action = new RunCLICommandCapability({ env, mode: "full", timeoutMs: 300 });
  const run = async (command, ...args) => (await action.execute({ command, args }, context)).data;

  assert.deepEqual(await run("sh", "-c", "echo half; echo broken >&2; exit 3"), { exitCode: 3, stdout: "half", stderr: "broken" });
  assert.equal((await run("plaios-no-such-command")).exitCode, 127);
  assert.equal((await run("/etc/hosts")).exitCode, 126);

  const slow = await run("sh", "-c", "echo started; exec sleep 5");
  assert.equal(slow.exitCode, 124);
  assert.equal(slow.stdout, "started");
  assert.match(slow.stderr, /Stopped after 0\.3 seconds/);

  const cancelled = await action.execute({ command: "sleep", args: ["5"] }, { ...context, signal: AbortSignal.timeout(50) });
  assert.equal(cancelled.error.code, "COMMAND_FAILED");
});

test("only known commands with known arguments count as reading", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "plaios-cli-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "notes.txt"), "hello");
  await writeFile(join(cwd, ".env"), "KEY=1");
  await symlink(join(cwd, ".env"), join(cwd, "innocent.txt"));

  const action = new RunCLICommandCapability({ env, cwd, mode: "full" });
  const reads = async (line) => {
    const [command, ...args] = line.split(" ");

    return (await action.approvalSubject({ command, args })).readOnly;
  };

  for (const line of [
    "ls -la /home", "df -h", "free -m", "uptime", "cat notes.txt", "head -n 20 notes.txt", "tail -50 notes.txt", "wc -l notes.txt",
    "grep -n hello notes.txt", "find . -name *.ts -mtime -1", "du -sh .", "du -h --max-depth=1", "date", "date +%F", "date -d tomorrow +%F",
    "ps aux", "ps -ef", "ps -eo pid,comm,pcpu,pmem --sort=-pcpu", "ps -p 12,13", "ps aux --sort=-pmem", "ps axo pid,etime,args", "ps -o pid,etime -p 12",
    "top -bn1", "ss -tlnp", "ip a", "ip -br addr", "ip route show", "systemctl --user status agent-os-v2.service", "systemctl --user list-timers --all",
    "systemctl is-active docker", "journalctl --user -u agent-os-v2 -n 50 --no-pager", "docker ps -a", "docker logs --tail 50 web", "docker stats --no-stream",
  ]) assert.equal(await reads(line), true, line);

  for (const line of [
    "rm x", "sudo ls", "env", "bash -lc ls", "python3 -c print(1)", "ssh host uptime", "curl http://localhost", "git status", "constructor", "__proto__",
    "cat .env", "cat innocent.txt", "cat ./notes.txt .env", "head -c 10 /proc/self/environ", "cat /home/u/.ssh/id_ed25519", "cat keys/server.pem",
    "cat docker-compose.yml", "cat app.config.js", "cat data/agent-os.sqlite", "grep -r KEY .", "grep -R KEY .", "grep --recursive KEY .", "grep -f .env x", "grep KEY .env",
    "wc --files0-from=.env", "du --files0-from=.env", "find . -delete", "find . -exec rm {} ;", "find . -fprintf out x", "find -files0-from .env",
    "date -s tomorrow", "date --set=tomorrow", "date --se=tomorrow", "date 010100002030", "date -f .env", "hostname new-name", "hostname -F name",
    "ps auxe", "ps e", "ps axeww", "ps -o environ", "ps -eo pid,environ", "ps axo pid e", "ss -K", "ss --kill", "ip link set eth0 down", "ip addr add 1.1.1.1 dev eth0", "ip -b file",
    "ip netns exec x ls", "systemctl restart docker", "systemctl show x", "systemctl cat x", "systemctl --root=/x status", "systemctl -H host status",
    "journalctl --vacuum-size=1", "journalctl --rotate", "journalctl --vacuum-si=1", "journalctl --cursor-file=x", "docker rm web", "docker -H tcp://x ps", "docker inspect web",
    "docker exec web ls", "docker --config x ps", "top", "sort -o out notes.txt",
  ]) assert.equal(await reads(line), false, line);
});

test("a permanent permission covers a script with any arguments, until the script changes", async (t) => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "plaios-cli-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const script = join(cwd, "add event.py");
  await writeFile(script, "print(1)");
  await writeFile(join(cwd, "job.sh"), "#!/bin/sh\necho ok");
  await writeFile(join(cwd, "program"), "\x7fELF");

  const action = new RunCLICommandCapability({ env: { getAll: () => ({ HOME: cwd }) }, cwd, mode: "full" });
  const subject = (command, ...args) => action.approvalSubject({ command, args });
  const key = async (...line) => (await subject(...line)).scope.key;

  const monday = await subject("python3", "-I", script, "--title", "it's on");
  assert.equal(monday.readOnly, false);
  assert.equal(monday.preview, `python3 -I '${script}' --title 'it'\\''s on'`);
  assert.equal(monday.scope.label, `python3 '${script}' con qualsiasi argomento`);

  // Same job, other words for it.
  assert.equal(await key("/usr/bin/python3", "-I", "~/add event.py", "--title", "other"), monday.scope.key);
  assert.equal(await key("./job.sh", "a"), await key(join(cwd, "job.sh"), "b"));

  // A different job.
  for (const line of [
    ["python3", script], ["node", script], ["python3", "-I", "-c", script], ["python3", "-m", "http.server"], ["/tmp/python3", "-I", script],
  ]) assert.notEqual(await key(...line), monday.scope.key, line.join(" "));

  // Code written inline, installed programs and missing files: only these exact words.
  for (const [command, argument] of [["bash", "-lc"], ["python3", "-c"], ["./program", "a"], ["/usr/bin/npx", "a"], ["python3", "missing.py"], ["ssh", "host"]]) {
    assert.notEqual(await key(command, argument, "x"), await key(command, argument, "y"), command);
    assert.equal(await key(command, argument, "x"), await key(command, argument, "x"), command);
  }

  await writeFile(script, "print(2)");
  assert.notEqual(await key("python3", "-I", script, "--title", "it's on"), monday.scope.key);

  assert.deepEqual(await subject(""), {});
  assert.deepEqual(await action.approvalSubject({ command: "ls", args: "x" }), {});
});
