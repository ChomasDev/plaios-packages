import readline from "node:readline";

let nextThread = 1;
let nextTurn = 1;

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

for await (const line of lines) {
  const message = JSON.parse(line);
  if (message.method === "initialized") continue;
  if (message.method === "initialize") {
    send({ id: message.id, result: { userAgent: "fake", codexHome: "/tmp", platformFamily: "unix", platformOs: "test" } });
    continue;
  }
  if (message.method === "thread/start") {
    const id = `thread-${nextThread++}`;
    send({ id: message.id, result: { thread: { id }, model: "resolved-model" } });
    continue;
  }
  if (message.method === "turn/start") {
    const id = `turn-${nextTurn}`;
    const number = nextTurn++;
    const step = number === 1
      ? { type: "function-call", name: "lookup", arguments: {}, text: null, finishOnSuccess: false }
      : { type: "text", name: "", arguments: null, text: "ok", finishOnSuccess: false };
    const text = message.params.outputSchema ? JSON.stringify(step) : `process-turn-${number}`;
    send({ id: message.id, result: { turn: { id, status: "inProgress", items: [] } } });
    if (message.params.model.startsWith("metered")) {
      const total = { inputTokens: number * 10, outputTokens: number * 3 };
      const last = { inputTokens: 8, outputTokens: 2 };
      for (const snapshot of [last, total, total]) {
        send({
          method: "thread/tokenUsage/updated",
          params: {
            threadId: message.params.threadId,
            turnId: id,
            tokenUsage: { total: snapshot, last },
          },
        });
      }

      send({
        method: "thread/tokenUsage/updated",
        params: {
          threadId: message.params.threadId,
          turnId: "unrelated-turn",
          tokenUsage: { total: { inputTokens: 999, outputTokens: 999 } },
        },
      });
    }

    if (message.params.model === "metered-failure") {
      send({
        method: "turn/completed",
        params: {
          threadId: message.params.threadId,
          turn: { id, status: "failed", error: { message: "private SDK failure" } },
        },
      });
      continue;
    }

    send({ method: "item/completed", params: { threadId: message.params.threadId, turnId: id, item: { type: "agentMessage", id: `item-${id}`, text } } });
    send({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id, status: "completed", items: [] } } });
    continue;
  }
  if (message.id !== undefined) send({ id: message.id, result: {} });
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
