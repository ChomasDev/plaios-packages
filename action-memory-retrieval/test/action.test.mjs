// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { MemoryRetrievalCapability } from "../dist/src/index.js";

/** @typedef {import("@plaios/core/domain").MemoryEntry} MemoryEntry */
/** @typedef {import("@plaios/core/domain").MemoryQuery} MemoryQuery */
/** @typedef {import("@plaios/core/domain").Memory} Memory */
/** @typedef {import("@plaios/core/domain").CapabilityExecutionContext} ExecutionContext */
/** @typedef {import("@plaios/core/domain").MemoryAssociation} Link */

/** @type {ExecutionContext} */
const caller = {
  runId: "run-1",
  callId: "call-1",
  userId: "thomas",
  sessionId: "telegram-1",
  startedAt: new Date(),
  metadata: { inputMessageId: "input-1", channel: "telegram" },
};
const input = { query: "AgentOS", limit: null, kinds: null };

/** @type {MemoryEntry} */
const fact = {
  id: "fact-1",
  kind: "semantic",
  userId: caller.userId,
  content: "AgentOS v2",
  createdAt: new Date("2026-08-01T00:00:00Z"),
  metadata: { graphScore: 0.9 },
};

/** @type {MemoryEntry} */
const source = {
  ...fact,
  id: "chat-user-random",
  kind: "working",
  sessionId: caller.sessionId,
  metadata: {
    namespace: "chat-history",
    role: "user",
    sourceMessageId: "input-1",
    channel: "telegram",
  },
};

/** @param {MemoryEntry[]} entries */
function fixture(entries) {
  /** @type {MemoryQuery[]} */
  const queries = [];
  /** @type {Link[]} */
  const links = [];
  /** @type {Memory} */
  const memory = {
    async remember() {},
    async recall(query = {}) {
      queries.push(query);

      return entries;
    },
    async get() { throw new Error("Unscoped get"); },
    async clear() { return 0; },
    async forget() { return false; },
    async associate(edge) { links.push(edge); },
  };

  const action = new MemoryRetrievalCapability({ memory, defaultLimit: 10, maxLimit: 25 });

  return { action, memory, queries, links };
}

test("retrieves only the requested user's durable memory and links that user's current turn", async () => {
  const { action, queries, links } = fixture([
    { ...fact, id: "other", userId: "bob", content: "private" },
    { ...fact, id: "unowned", userId: undefined, content: "private" },
    { ...fact, id: "guest", metadata: { guest: true }, content: "private" },
    { ...source, id: "foreign-message", userId: "bob" },
    { ...source, id: "different-session", sessionId: "other" },
    source,
    fact,
  ]);
  const result = await action.execute(input, caller);
  assert.ok(result.success);
  assert.equal(result.data.count, 1);
  assert.equal(result.data.results[0].id, fact.id);
  assert.equal(result.data.results[0].graphScore, 0.9);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.ok(queries.every((query) => query.userId === caller.userId));
  assert.equal(queries[1]?.sessionId, caller.sessionId);
  assert.equal(links.length, 1);
  assert.equal(links[0].userId, caller.userId);
  assert.equal(links[0].sourceId, source.id);
  assert.equal(links[0].targetId, fact.id);
  assert.equal(action.microfrontendData().maxLimit, 25);
});

test("rejects guests and anonymous callers before accessing any memory", async () => {
  const { action, queries, links } = fixture([fact]);

  for (const context of [
    ...[undefined, "", " ", "guest", "anon", "anonymous", "unknown", " thomas", "plaios-session:abc"]
      .map((userId) => ({ ...caller, userId })),
    { ...caller, metadata: { guest: true } },
    { ...caller, guest: { instructions: "Help" } },
    { ...caller, metadata: { anonymous: true } },
  ]) {
    const result = await action.execute(input, context);
    assert.ok(!result.success);
    assert.equal(result.error.retryable, false);
  }

  assert.equal(queries.length, 0);
  assert.equal(links.length, 0);
});

test("does not accept an identity in arguments or expand an invalid kind to a global query", async () => {
  const { action, queries } = fixture([fact]);
  /** @type {import("@plaios/core/domain").Capability} */
  const tool = action;

  for (const args of [
    { ...input, userId: "bob" },
    { ...input, kinds: ["working"] },
    { ...input, kinds: "semantic" },
  ]) {
    const result = await tool.execute(args, caller);
    assert.ok(!result.success);
  }

  assert.equal(queries.length, 0);
});

test("missing or foreign source messages cannot create links, and private provider failures stay private", async () => {
  const { action, memory, links } = fixture([
    fact,
    { ...source, userId: "bob" },
    { ...source, metadata: { ...source.metadata, sourceMessageId: "different" } },
  ]);
  assert.ok((await action.execute(input, caller)).success);
  assert.equal(links.length, 0);

  memory.recall = async () => { throw new Error("private provider details"); };

  const result = await action.execute(input, caller);
  assert.ok(!result.success);
  assert.equal(result.error.code, "MEMORY_RETRIEVAL_FAILED");
  assert.doesNotMatch(JSON.stringify(result), /private/);
});
