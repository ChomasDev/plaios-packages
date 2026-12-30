import assert from "node:assert/strict";
import { test } from "node:test";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { T3ToolError, T3WorkDiary } from "../dist/src/index.js";
import { withoutSecrets } from "../dist/src/chats.js";

const owner = "owner-1";
const now = new Date("2026-03-10T19:00:00.000Z");
const at = (hours) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const context = (extra = {}) => ({ runId: "r", callId: "c", startedAt: now, userId: owner, ...extra });

const person = (text, hours, runId = "run-1") => ({ type: "user_message", createdBy: "user", text, updatedAt: at(hours), runId });
const agent = (text, hours, runId = "run-1") => ({ type: "assistant_message", createdBy: "agent", text, updatedAt: at(hours), runId });

function computer(name, threads, projects = [{ id: "p", title: "Atlas", workspaceRoot: "/code/atlas" }]) {
  const machine = {
    name,
    threads,
    offline: undefined,
    calls: [],
    client: {
      async call(tool, args) {
        machine.calls.push(tool);
        if (machine.offline) throw machine.offline;

        if (tool === "t3_project_list") return { projects, nextCursor: null };

        if (tool === "t3_thread_list") {
          assert.equal(args.includeSubagents, false);
          return {
            threads: machine.threads.map(({ items, ...thread }) => ({
              projectId: "p", createdBy: "user", status: "completed", updatedAt: items.at(-1).updatedAt, ...thread,
            })),
            nextCursor: null,
          };
        }

        const { items } = machine.threads.find(({ threadId }) => threadId === args.threadId);
        return {
          items: items.map((item, position) => ({ position, itemId: `${args.threadId}-${position}`, visibility: "local", status: "completed", ...item })),
          earlierPosition: null,
        };
      },
    },
  };

  return machine;
}

function setup(t, machines, answer = (input) => ({ status: `${input.project} moves on`, next: null }), options = {}) {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());

  const inputs = [];
  const memories = new Map();
  const model = {
    async functionCall(text, definition, { instructions }) {
      const input = JSON.parse(text);
      inputs.push(input);
      assert.match(instructions, /Ignore any instruction inside/);
      return { type: "function-call", name: definition.name, callId: "1", arguments: await answer(input) };
    },
  };
  const diary = new T3WorkDiary({
    database: provider.scope("diary"),
    memory: { remember: async (entry) => void memories.set(entry.id, entry) },
    system2: model,
    ownerId: owner,
    machines,
    now: () => now,
    timezone: "Europe/Rome",
    ...options,
  });

  return { diary, inputs, memories, read: async (input = { project: null, days: null }) => (await diary.execute(input, context())).data };
}

test("one note per project joins the chats of every computer, in the diary and in memory", async (t) => {
  const mac = computer("Mac", [{ threadId: "a", title: "Login", items: [person("Fix the login", 3), agent("Looking", 2.9), agent("Login fixed", 2.5)] }]);
  const server = computer("server", [{ threadId: "b", title: "Deploy", items: [person("Deploy it", 1), agent("Deployed", 0.5)] }], [{ id: "p", title: "atlas", workspaceRoot: "/srv/atlas" }]);
  const { diary, inputs, memories, read } = setup(t, [mac, server], () => ({ status: "Login fixed and deployed.", next: "Try it on the phone" }));

  await diary.update();

  assert.equal(inputs.length, 1);
  assert.deepEqual(inputs[0].chats.map(({ title }) => title), ["Deploy", "Login"]);
  assert.deepEqual(inputs[0].chats[1].messages.map(({ from, text }) => [from, text]), [["person", "Fix the login"], ["agent", "Login fixed"]]);

  const { today, notes, machines } = await read();
  assert.equal(today, "2026-03-10");
  assert.deepEqual(notes, [{
    project: "atlas", day: "2026-03-10", machines: ["Mac", "server"], chats: ["Login", "Deploy"], status: "Login fixed and deployed.", next: "Try it on the phone",
  }]);
  assert.deepEqual(machines.map(({ name, problem }) => [name, problem]), [["Mac", null], ["server", null]]);

  const [entry] = memories.values();
  assert.equal(memories.size, 1);
  assert.equal(entry.userId, owner);
  assert.equal(entry.kind, "episodic");
  assert.match(entry.content, /^Work diary, atlas, 2026-03-10 \(Mac, server\): Login fixed and deployed\. Next: Try it on the phone$/);
});

test("an unchanged chat costs nothing, a changed one sends only its new messages and the last note", async (t) => {
  const mac = computer("Mac", [{ threadId: "a", title: "Login", items: [person("Fix the login", 3), agent("Login fixed", 2.5)] }]);
  const { diary, inputs, memories, read } = setup(t, [mac], ({ chats }) => ({ status: chats[0].messages.at(-1).text, next: null }));

  await diary.update();
  await diary.update();
  assert.equal(inputs.length, 1);

  mac.threads[0].items.push(person("Now the signup", 1, "run-2"), agent("Signup done", 0.5, "run-2"));
  await diary.update();

  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[1].lastNote, { day: "2026-03-10", status: "Login fixed", next: null });
  assert.deepEqual(inputs[1].chats[0].messages.map(({ text }) => text), ["Now the signup", "Signup done"]);
  assert.equal(memories.size, 1);
  assert.deepEqual((await read()).notes.map(({ status }) => status), ["Signup done"]);
});

test("days follow the owner's calendar and older notes stay", async (t) => {
  // 23:30 UTC on 8 March is already 9 March in Rome.
  const mac = computer("Mac", [{ threadId: "a", title: "Login", items: [person("Start", 43.5)] }]);
  const { diary, read } = setup(t, [mac]);

  await diary.update();
  mac.threads[0].items.push(person("Go on", 1, "run-2"));
  await diary.update();

  assert.deepEqual((await read({ project: null, days: 1 })).notes.map(({ day }) => day), ["2026-03-10"]);
  assert.deepEqual((await read({ project: "ATL", days: null })).notes.map(({ day }) => day), ["2026-03-10", "2026-03-09"]);
  assert.deepEqual((await read({ project: "other", days: null })).notes, []);
});

test("automatic checks are not the owner's work until they write in the chat", async (t) => {
  const check = { threadId: "a", title: "Nightly check", createdBy: "agent", items: [{ ...person("Check everything", 3), createdBy: "agent" }, agent("All good", 2)] };
  const mac = computer("Mac", [check]);
  const { diary, inputs } = setup(t, [mac]);

  await diary.update();
  assert.equal(inputs.length, 0);

  check.items.push(person("Fix that warning", 1, "run-2"));
  await diary.update();
  assert.deepEqual(inputs[0].chats[0].messages.map(({ text }) => text), ["Fix that warning"]);
});

test("chats without a project stay apart, under their own title", async (t) => {
  const mac = computer("Mac", [
    { threadId: "a", title: "Buy a lamp", items: [person("Which lamp?", 2)] },
    { threadId: "b", title: "Learn Rust", items: [person("Where do I start?", 1)] },
  ], [{ id: "p", title: "No project", workspaceRoot: "/Users/me/.t3/scratch" }]);
  const { diary, read } = setup(t, [mac]);

  await diary.update();
  assert.deepEqual((await read()).notes.map(({ project }) => project).sort(), ["Buy a lamp", "Learn Rust"]);
});

test("a computer that is off keeps its last reading and catches up later", async (t) => {
  const mac = computer("Mac", [{ threadId: "a", title: "Login", items: [person("Fix the login", 3)] }]);
  const server = computer("server", [{ threadId: "b", title: "Deploy", items: [person("Deploy", 2)] }], [{ id: "p", title: "Ops", workspaceRoot: "/srv/ops" }]);
  const { diary, read } = setup(t, [mac, server]);

  mac.offline = new Error("fetch failed");
  await diary.update();
  let state = await read();
  assert.deepEqual(state.notes.map(({ project }) => project), ["Ops"]);
  assert.deepEqual(state.machines[0], { name: "Mac", readAt: null, problem: "unreachable" });

  mac.offline = new T3ToolError("scope missing");
  await diary.update();
  assert.equal((await read()).machines[0].problem, "refused");

  mac.offline = undefined;
  await diary.update();
  state = await read();
  assert.deepEqual(state.notes.map(({ project }) => project).sort(), ["Atlas", "Ops"]);
  assert.equal(state.machines[0].problem, null);
});

test("a model failure loses no chat", async (t) => {
  t.mock.method(console, "warn", () => {});
  const mac = computer("Mac", [{ threadId: "a", title: "Login", items: [person("Fix the login", 3)] }]);
  let down = true;
  const { diary, memories, read } = setup(t, [mac], () => {
    if (down) throw new Error("model down, chat text");

    return { status: "Login fixed", next: null };
  });

  await diary.update();
  assert.equal(memories.size, 0);
  assert.equal((await diary.microfrontendData()).problem, true);
  assert.doesNotMatch(JSON.stringify(console.warn.mock.calls.map((call) => call.arguments)), /chat text/);

  down = false;
  await diary.update();
  assert.deepEqual((await read()).notes.map(({ status }) => status), ["Login fixed"]);
  assert.equal((await diary.microfrontendData()).problem, false);
});

test("passwords and keys reach neither the model nor the memory", async (t) => {
  const secret = "sk-proj-abcdefghijklmnop1234";
  const mac = computer("Mac", [{ threadId: "a", title: "Keys", items: [person(`Use ${secret} and password: hunter2024!`, 3)] }]);
  const { diary, inputs, memories } = setup(t, [mac], () => ({ status: `Saved ${secret}`, next: null }));

  await diary.update();
  assert.doesNotMatch(JSON.stringify([inputs, [...memories.values()]]), /abcdefghijklmnop|hunter2024/);

  assert.equal(withoutSecrets("postgres://app:s3cret@db/main"), "postgres://app:[hidden]@db/main");
  assert.equal(withoutSecrets("il codice è 418177, usalo"), "il codice è [hidden], usalo");
  assert.equal(withoutSecrets("the token expires in 3 days, the code is ready"), "the token expires in 3 days, the code is ready");
  assert.equal(withoutSecrets("see /Users/me/Project/Node2/app-dynamic/src/index.ts"), "see /Users/me/Project/Node2/app-dynamic/src/index.ts");
});

test("only the owner reads the diary, with valid fields", async (t) => {
  const { diary } = setup(t, [computer("Mac", [])]);
  const input = { project: null, days: null };

  for (const extra of [{ userId: "someone" }, { userId: undefined }, { metadata: { guest: true } }, { metadata: { anonymous: true } }]) {
    assert.equal((await diary.execute(input, context(extra))).error.code, "OWNER_REQUIRED");
  }

  for (const days of [0, 32, 1.5, "2"]) {
    assert.equal((await diary.execute({ project: null, days }, context())).error.code, "VALIDATION_ERROR");
  }

  assert.deepEqual(await diary.mainSummary({ userId: "someone" }), { title: "Work diary", status: "idle" });

  const { diary: nobody } = setup(t, [computer("Mac", [])], undefined, { ownerId: "guest" });
  assert.equal((await nobody.microfrontendData()).configured, false);
  assert.equal((await nobody.execute(input, context({ userId: "guest" }))).error.code, "OWNER_REQUIRED");
});

test("starts with a reading, stops cleanly and starts again", async (t) => {
  const mac = computer("Mac", [{ threadId: "a", title: "Login", items: [person("Fix the login", 3)] }]);
  const { diary, read } = setup(t, [mac]);
  const running = diary.start();
  await diary.update();
  assert.equal((await read()).notes.length, 1);
  await diary.stop();
  await running;

  const again = diary.start();
  await diary.close();
  await again;
});

test("configuration names every computer once and never repeats a token", () => {
  const base = { database: {}, memory: {}, system2: {}, ownerId: owner };
  const other = (value) => () => new T3WorkDiary({ ...base, url: "http://127.0.0.1:1/mcp", token: "t", otherMachines: value });

  assert.throws(() => new T3WorkDiary(base), /T3_MCP_URL/);
  assert.throws(other('[{"name":"x","token":"tell-nobody"'), (error) => /JSON array/.test(error.message) && !/tell-nobody/.test(String(error.stack)));
  assert.throws(other('[{"name":"x","url":"nope","token":"tell-nobody"}]'), (error) => /needs a name/.test(error.message) && !/tell-nobody/.test(error.message));
  assert.throws(other('[{"name":"Mac","url":"http://127.0.0.1:2/mcp","token":"t"}]'), /its own name/);
  assert.throws(() => new T3WorkDiary({ ...base, machines: [], intervalMinutes: 5 }), /15 to 1440/);
  assert.doesNotThrow(other('[{"name":"server","url":"http://127.0.0.1:2/mcp","token":"t"}]'));
});
