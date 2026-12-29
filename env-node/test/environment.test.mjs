import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs, { link, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CompositeEnvironment, DotenvEnvironment, MapEnvironment, ProcessEnvironment, parseDotenv } from "../dist/src/index.js";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "plaios-env-node-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  return directory;
}

test("parses dotenv and ignores comments", () => {
  assert.deepEqual(Object.fromEntries(parseDotenv("A=one\n# no\nB='two words'\nEMPTY=\n")), { A: "one", B: "two words", EMPTY: "" });
});

test("composite environment preserves first-provider precedence", () => {
  const env = new CompositeEnvironment({ providers: [new MapEnvironment({ A: "first" }), new MapEnvironment({ A: "second", B: "value" })] });
  assert.equal(env.get("A"), "first");
  assert.equal(env.getRequired("B"), "value");
});

test("map status never returns variable values or fragments, even for ordinary names", () => {
  const values = { COLOR: "hidden-color", API_TOKEN: "hidden-token", EMPTY: "" };
  const env = new MapEnvironment({ values });
  const data = env.microfrontendData();

  assert.equal(env.get("COLOR"), values.COLOR);
  assert.doesNotMatch(JSON.stringify(data), /hidden-/);
  assert.deepEqual(data.variables.map(({ key, value, displayValue, secret, isSet }) => (
    [key, value, displayValue, secret, isSet]
  )), [
    ["COLOR", "", "••••", true, true],
    ["API_TOKEN", "", "••••", true, true],
    ["EMPTY", "", "Not set", true, false],
  ]);
});

test("dotenv and composite bridges keep arbitrary values private on read and update", async (t) => {
  const directory = await fixture(t);
  await writeFile(join(directory, ".env"), "PLAIOS_FIXTURE_COLOR=hidden-color\n", "utf8");
  const dotenv = new DotenvEnvironment({ cwd: directory });
  const composite = new CompositeEnvironment({ providers: [dotenv] });
  const data = composite.microfrontendData();

  assert.doesNotMatch(JSON.stringify(data), /hidden-/);
  assert.equal(data.variables[0].displayValue, "••••");

  const updated = await data.update({
    PLAIOS_FIXTURE_COLOR: "   ",
    PLAIOS_FIXTURE_TOKEN: "hidden-replacement",
  });

  assert.equal(dotenv.get("PLAIOS_FIXTURE_COLOR"), "hidden-color");
  assert.equal(dotenv.get("PLAIOS_FIXTURE_TOKEN"), "hidden-replacement");
  assert.doesNotMatch(JSON.stringify(updated), /hidden-/);
  assert.ok(updated.every(({ value, displayValue }) => value === "" && displayValue === "••••"));
});

test("unrelated and rejected edits preserve structured credentials across reloads", async (t) => {
  const cwd = await fixture(t);

  const devices = JSON.stringify([{ privateKey: "fixture\nkey" }]);
  const source = `PLAIOS_FIXTURE_DEVICES='${devices}'\n`;
  const file = join(cwd, ".env");
  await writeFile(file, source);

  const env = new DotenvEnvironment({ cwd });
  const { update } = env.microfrontendData();
  await update({ PLAIOS_FIXTURE_DEVICES: "" });
  assert.equal(await readFile(file, "utf8"), source);

  await assert.rejects(
    update({ PLAIOS_FIXTURE_DEVICES: "replacement", "BAD-NAME": "invalid" }),
    /Invalid environment variable name/,
  );
  assert.equal(env.get("PLAIOS_FIXTURE_DEVICES"), devices);

  await update({ PLAIOS_FIXTURE_OPTION: "updated" });
  const reloaded = new DotenvEnvironment({ cwd });

  assert.equal(reloaded.get("PLAIOS_FIXTURE_DEVICES"), devices);
  assert.equal(reloaded.get("PLAIOS_FIXTURE_OPTION"), "updated");
});

test("dotenv web bridge can add variables while keeping secrets masked", async (t) => {
  const directory = await fixture(t);
  await writeFile(join(directory, ".env"), "PLAIOS_FIXTURE_EXISTING=value\n", "utf8");
  const env = new DotenvEnvironment({ cwd: directory });
  const data = env.microfrontendData();
  await data.update?.({ PLAIOS_FIXTURE_URL: "https://fixture.invalid", PLAIOS_FIXTURE_TOKEN: "very-secret-token" });

  assert.equal(env.get("PLAIOS_FIXTURE_URL"), "https://fixture.invalid");
  assert.equal(env.get("PLAIOS_FIXTURE_TOKEN"), "very-secret-token");
  assert.equal(data.variables.find(({ key }) => key === "PLAIOS_FIXTURE_TOKEN"), undefined);
  const refreshed = env.microfrontendData().variables.find(({ key }) => key === "PLAIOS_FIXTURE_TOKEN");
  assert.equal(refreshed?.value, "");
  assert.equal(refreshed?.secret, true);
  assert.equal((await readFile(join(directory, ".env"), "utf8")).includes("very-secret-token"), true);
});

test("dotenv web bridge rejects invalid variable names", async (t) => {
  const directory = await fixture(t);
  const env = new DotenvEnvironment({ cwd: directory });
  await assert.rejects(
    () => env.microfrontendData().update?.({ "BAD-NAME": "value" }),
    /Invalid environment variable name/,
  );
});

test("host keys cannot be read, counted, updated or removed through any provider", async (t) => {
  const cwd = await fixture(t);
  const original = "# unchanged\r\n  plaios_ADMIN_Origin = 'fixture-original'  \r\nPLAIOS_FIXTURE_FLAG=yes\r\n";
  await writeFile(join(cwd, ".env"), original);
  await writeFile(join(cwd, ".env.example"), "PLAIOS_ADMIN_TOKEN=\nPLAIOS_FIXTURE_NEW=\n");

  const values = { plaios_ADMIN_Origin: "fixture-original", PLAIOS_FIXTURE_FLAG: "yes", PLAIOS_FIXTURE_EMPTY: "" };
  const dotenv = new DotenvEnvironment({ cwd });
  const map = new MapEnvironment({ values });
  const composite = new CompositeEnvironment({ providers: [dotenv] });

  for (const provider of [dotenv, map, new ProcessEnvironment({ values }), composite]) {
    const data = provider.microfrontendData();

    assert.equal(provider.get("plaios_ADMIN_Origin"), undefined);
    assert.deepEqual(provider.getAll(), { PLAIOS_FIXTURE_FLAG: "yes" });
    assert.equal(data.configuredCount, 1);
    assert.doesNotMatch(JSON.stringify(data), /plaios_admin_|fixture-original/i);
  }

  for (const key of ["PLAIOS_ADMIN_TOKEN", "plaios_ADMIN_Origin", " pLaIoS_adMIn_Future "]) {
    for (const value of ["fixture-new", "", null]) {
      await assert.rejects(
        composite.microfrontendData().update({ PLAIOS_FIXTURE_FLAG: "changed", [key]: value }),
        (error) => /reserved/.test(error.message) && !/plaios_admin_|fixture-new/i.test(error.message),
      );
    }

    assert.throws(() => map.set(key, "fixture-new"), /reserved/);
    assert.throws(() => map.delete(key), /reserved/);
  }

  assert.equal(await readFile(join(cwd, ".env"), "utf8"), original);
  const result = await dotenv.microfrontendData().update({ PLAIOS_FIXTURE_NEW: "added" });
  assert.doesNotMatch(JSON.stringify(result), /plaios_admin_|fixture-original/i);
  assert.equal(await readFile(join(cwd, ".env"), "utf8"), original + "PLAIOS_FIXTURE_NEW=added\r\n");
});

test("overlapping edits from separate adapters merge in order and see recent file changes", async (t) => {
  const cwd = await fixture(t);
  const left = new DotenvEnvironment({ cwd });
  const right = new DotenvEnvironment({ cwd, filePath: "./nested/../.env" });
  const file = join(cwd, ".env");
  await writeFile(file, "# added after initialization\nPLAIOS_FIXTURE_LOCAL=keep", { mode: 0o644 });

  const jobs = Array.from({ length: 20 }, (_, index) => {
    const adapter = index % 2 ? left : right;

    return adapter.microfrontendData().update({
      ["PLAIOS_FIXTURE_" + index]: "value-" + index,
      PLAIOS_FIXTURE_LAST: String(index),
    });
  });
  await Promise.all(jobs);

  const reloaded = new DotenvEnvironment({ cwd });

  for (let index = 0; index < jobs.length; index += 1) {
    assert.equal(reloaded.get("PLAIOS_FIXTURE_" + index), "value-" + index);
  }

  assert.equal(reloaded.get("PLAIOS_FIXTURE_LAST"), "19");
  assert.equal(reloaded.get("PLAIOS_FIXTURE_LOCAL"), "keep");
  assert.deepEqual(left.getAll(), reloaded.getAll());
  assert.deepEqual(await readdir(cwd), [".env"]);

  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("the legacy temporary name and a pre-existing link at the random name are never touched", async (t) => {
  const cwd = await fixture(t);
  const target = join(cwd, "unrelated");
  const legacy = join(cwd, ".env.agent-os-tmp");
  await writeFile(target, "untouched");
  await symlink(target, legacy);

  const { update } = new DotenvEnvironment({ cwd }).microfrontendData();
  const open = fs.open;
  let collision;

  t.mock.method(fs, "open", async (path, flags, mode) => {
    assert.equal(flags, "wx");
    assert.equal(mode, 0o600);
    collision = path;
    await symlink(target, collision);

    return open(path, flags, mode);
  }, { times: 1 });

  await assert.rejects(update({ PLAIOS_FIXTURE_NEW: "first" }), { code: "EEXIST" });
  await update({ PLAIOS_FIXTURE_NEW: "second" });

  assert.notEqual(collision, legacy);
  assert.equal(await readlink(legacy), target);
  assert.equal(await readlink(collision), target);
  assert.equal(await readFile(target, "utf8"), "untouched");
  assert.equal(await readFile(join(cwd, ".env"), "utf8"), "PLAIOS_FIXTURE_NEW=second\n");
});

test("linked destinations block edits without changing memory or the linked file", async (t) => {
  const cwd = await fixture(t);
  const env = new DotenvEnvironment({ cwd });
  const file = join(cwd, ".env");
  const target = join(cwd, "target");
  await writeFile(target, "PLAIOS_FIXTURE_ORIGINAL=keep\n");

  for (const createLink of [symlink, link]) {
    await createLink(target, file);
    await assert.rejects(env.microfrontendData().update({ PLAIOS_FIXTURE_NEW: "blocked" }), /linked/);
    assert.deepEqual(env.getAll(), {});
    assert.equal(await readFile(target, "utf8"), "PLAIOS_FIXTURE_ORIGINAL=keep\n");
    await rm(file);
  }

  await env.microfrontendData().update({ PLAIOS_FIXTURE_NEW: "allowed" });
  assert.equal(env.get("PLAIOS_FIXTURE_NEW"), "allowed");
});

test("failed flush and rename leave no scratch files, preserve memory and release the queue", async (t) => {
  const cwd = await fixture(t);
  const env = new DotenvEnvironment({ cwd });
  const { update } = env.microfrontendData();
  const open = fs.open;

  t.mock.method(fs, "open", async (...args) => {
    const file = await open(...args);
    t.mock.method(file, "sync", async () => { throw new Error("fixture flush failure"); });

    return file;
  }, { times: 1 });

  await assert.rejects(update({ PLAIOS_FIXTURE_A: "first" }), /fixture flush failure/);
  assert.deepEqual(await readdir(cwd), []);
  assert.deepEqual(env.getAll(), {});

  await update({ PLAIOS_FIXTURE_A: "kept" });
  t.mock.method(fs, "rename", async () => { throw new Error("fixture rename failure"); }, { times: 1 });

  const rejected = assert.rejects(update({ PLAIOS_FIXTURE_A: "lost" }), /fixture rename failure/);
  const queued = update({ PLAIOS_FIXTURE_B: "saved" });
  await Promise.all([rejected, queued]);

  assert.deepEqual(env.getAll(), { PLAIOS_FIXTURE_A: "kept", PLAIOS_FIXTURE_B: "saved" });
  assert.deepEqual(new DotenvEnvironment({ cwd }).getAll(), env.getAll());
  assert.deepEqual(await readdir(cwd), [".env"]);
});

test("edits handle duplicate assignments, deletion and quoted line breaks without injecting keys", async (t) => {
  const cwd = await fixture(t);
  const file = join(cwd, ".env");
  await writeFile(file, "PLAIOS_FIXTURE_DUP=one\nPLAIOS_FIXTURE_DUP=two\nPLAIOS_FIXTURE_DELETE=gone\n");
  const { update } = new DotenvEnvironment({ cwd }).microfrontendData();
  const value = 'line 1\nPLAIOS_ADMIN_TOKEN=fixture\n"line 3"';

  await update({ PLAIOS_FIXTURE_DUP: value, PLAIOS_FIXTURE_DELETE: null });

  const source = await readFile(file, "utf8");
  assert.equal(source.trim().split("\n").length, 1);
  assert.deepEqual(Object.fromEntries(parseDotenv(source)), { PLAIOS_FIXTURE_DUP: value });
});

test("process overrides are masked and read-only even for deletes and blank edits", async (t) => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, ".env"), "PLAIOS_FIXTURE_OVERRIDE=from-file\n");

  const script = [
    'import assert from "node:assert/strict";',
    'import { DotenvEnvironment } from ' + JSON.stringify(new URL("../dist/src/index.js", import.meta.url).href) + ';',
    'const { variables, update } = new DotenvEnvironment().microfrontendData();',
    'assert.equal(variables[0].source, "process");',
    'assert.doesNotMatch(JSON.stringify(variables), /from-process|from-file/);',
    'for (const value of ["change", "", null]) await assert.rejects(update({ PLAIOS_FIXTURE_OVERRIDE: value }), /read-only/);',
  ].join("\n");

  execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd,
    env: { PLAIOS_FIXTURE_OVERRIDE: "from-process" },
  });

  assert.equal(await readFile(join(cwd, ".env"), "utf8"), "PLAIOS_FIXTURE_OVERRIDE=from-file\n");
});

test("a replacement destination wins over an in-flight save and is merged on retry", async (t) => {
  const cwd = await fixture(t);
  const target = join(cwd, ".env");
  const replacement = join(cwd, "replacement");
  await writeFile(target, "PLAIOS_FIXTURE_FLAG=old\n");
  await writeFile(replacement, "PLAIOS_FIXTURE_FLAG=external\n");
  const env = new DotenvEnvironment({ cwd });
  const { update } = env.microfrontendData();

  const open = fs.open;
  t.mock.method(fs, "open", async (path, flags, mode) => {
    const file = await open(path, flags, mode);

    if (flags === "wx") await fs.rename(replacement, target);

    return file;
  }, { times: 2 });

  await assert.rejects(update({ PLAIOS_FIXTURE_NEW: "first" }), /changed during save/);
  assert.deepEqual(await readdir(cwd), [".env"]);
  assert.equal(await readFile(target, "utf8"), "PLAIOS_FIXTURE_FLAG=external\n");
  assert.deepEqual(env.getAll(), { PLAIOS_FIXTURE_FLAG: "old" });

  await update({ PLAIOS_FIXTURE_NEW: "retry" });
  assert.deepEqual(env.getAll(), { PLAIOS_FIXTURE_FLAG: "external", PLAIOS_FIXTURE_NEW: "retry" });
});

test("a swapped temporary path is neither installed nor removed by cleanup", async (t) => {
  const cwd = await fixture(t);
  const env = new DotenvEnvironment({ cwd });
  const unrelated = join(cwd, "unrelated");
  await writeFile(unrelated, "untouched");

  const open = fs.open;
  let swapped;
  t.mock.method(fs, "open", async (...args) => {
    const file = await open(...args);
    swapped = args[0];
    await rm(swapped);
    await symlink(unrelated, swapped);

    return file;
  }, { times: 1 });

  await assert.rejects(env.microfrontendData().update({ PLAIOS_FIXTURE_KEY: "blocked" }), /linked/);
  assert.equal(await readlink(swapped), unrelated);
  assert.equal(await readFile(unrelated, "utf8"), "untouched");
  await assert.rejects(stat(join(cwd, ".env")), { code: "ENOENT" });
  assert.deepEqual(env.getAll(), {});
});
