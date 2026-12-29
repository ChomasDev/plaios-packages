import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { SkillLearningProvider } from "@plaios/skill-learning";

export const request = "Prepare the weekly project report";

export function message(id, text = request, extra = {}) {
  return {
    id,
    userId: "alice",
    channel: "web",
    sessionId: "shared",
    text,
    createdAt: new Date(),
    ...extra,
  };
}

export function trace(runId, ok = true) {
  return {
    runId,
    tools: [
      { capabilityId: "reports.collect", ok: true, durationMs: 21 },
      { capabilityId: "reports.summarize", ok, durationMs: 15, ...(!ok && { errorCode: "TIMEOUT" }) },
    ],
  };
}

export async function fixture(t, options = {}) {
  const folder = await mkdtemp(join(tmpdir(), "plaios-skills-"));
  const events = [];
  let provider;

  t.after(async () => {
    await provider.close();
    await rm(folder, { recursive: true, force: true });
  });

  async function open(extra = {}) {
    await provider?.close();
    provider = new SQLiteDatabaseProvider({ databasePath: join(folder, "skills.sqlite") });
    const database = provider.scope("context-skill-learning");
    const plugin = new SkillLearningProvider({
      database,
      ownerId: "alice",
      events: { async publish(event) { events.push(event); } },
      ...options,
      ...extra,
    });

    return { plugin, database, events, open };
  }

  return open();
}

export async function repeat(plugin, extra = {}) {
  for (const id of ["one", "two"]) {
    const turn = message(id, request, extra);
    await plugin.contextFor(turn);
    await plugin.recordTurn(turn, "The answer is private.", trace(id));
  }

  return plugin.microfrontendData();
}

export function call(plugin, action, id = null, revision = null, extra = {}) {
  return plugin.execute({ action, id, revision }, {
    userId: "alice",
    runId: "test",
    callId: "test",
    startedAt: new Date(),
    ...extra,
  });
}
