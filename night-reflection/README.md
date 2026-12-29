# @plaios/night-reflection

Night Reflection compares a user's recent memories and prepares evidence for review. Run it manually or opt into a daily scan. Only the owner can save a proposed note. Every source memory stays in place.

## Host contract

Use interface `night-reflection.input` and instance `input:night-reflection`. The exported `NightReflectionAdapter` implements `InputInterface`, `Capability` and `MainContributor`.

```ts
import { NightReflectionAdapter } from "@plaios/night-reflection";

const reflection = new NightReflectionAdapter({ database, memory, ownerId, events });
const running = reflection.start(listener);
// The host can serve the page and the tool while the input is running.
await reflection.stop();
await running;
```

Provide a scoped `Database` and a `Memory` implementation. The host can inject an optional `EventBus` and optional `ownerId` from `AGENT_OS_USER_ID`. Protect the management bridge as an authenticated owner surface. Missing owner identity disables management and scheduling. Tool calls use their authenticated `userId`. Anonymous and guest calls are refused.

The input serves as a local clock. It never submits a prompt to the listener or invokes an agent, command or tool. Scheduling starts **off**. In the owner page choose a time in UTC and click **Attiva revisione giornaliera**. The initial time is 03:00 UTC. The schedule survives restarts, runs only while the host input is listening and skips missed runs. Turning the schedule off or stopping the input clears its timer. `close()` also stops it.

## Review flow

1. Click **Avvia revisione**. The adapter requests up to 300 recent memories for the given user and independently checks the owner on every result.
2. Inspect the source excerpts, dates and short reference IDs. Changed or missing sources are hidden and invalidate the affected proposal. Run a fresh review after changes.
3. Choose the current fact for a contradiction, or inspect the proposed text for other findings. **Salva come nota separata** appends a semantic memory linked to its sources. **Scarta** records a decision in the plugin database without writing to memory.

| Finding | Evidence | Saved note |
| --- | --- | --- |
| Matching memories | Two or more entries with normalized matching text | A reviewed fact linked to the copies |
| Possible contradiction | Different values for a labeled field or recognized English or Italian statements | Only the fact explicitly chosen by the owner |
| Related facts | Complementary fields about the same subject | A combined account that skips disputed values |
| Recurring procedure | Repeated procedural memories or repeated multi-step user requests | A quoted historical observation without a trigger or executable instruction |

The review accepts short text and simple objects with `text`, `fact` or `key` and `value` fields, optionally with `subject`. It skips assistant and proactive turns, known protocols, its own notes, suspicious commands, likely credentials and long or complex content. Detection is deterministic. Paraphrases and unrecognized fact formats can be missed. Source text remains untrusted and must be reviewed.

## Model capability and UI

`reflection.manage` exposes `manage_reflection` with a single field. `{"action":"run"}` performs a manual scan. `{"action":"status"}` reads the last result, schedule and counts. Neither returns source text or accepts an owner, schedule or review decision.

The default React export is `@plaios/night-reflection/web/input`, styled by `@plaios/night-reflection/web/styles.css`. Pass `await reflection.microfrontendData()` to the page. The owner bridge exposes `refresh()`, `run()`, `schedule(enabled, time)`, `apply(id, selectedRef?)` and `dismiss(id)`. `mainSummary({userId})` reads only the stored status and counts. Optional events are `reflection.completed`, `reflection.failed`, `reflection.applied` and `reflection.dismissed`. They carry identifiers and counts or categories, without memory text.

## Storage and limits

The scoped `reviews` table stores a per-user schedule, the last result, up to 32 pending findings with up to four source IDs each, and 128 recent decisions. Decisions outside that window can surface again. Each excerpt is limited to 180 characters. The database stores source references and digests, leaving the text in `Memory`. Source reads may affect retrieval weights if the memory provider reinforces reads.

The bridge re-reads evidence before displaying or saving it. A change to an ID, owner, text, kind or source date invalidates the review. The approved note uses a deterministic ID and the metadata namespace `night-reflection`. A retry after a failed database acknowledgement recognizes an identical note and refuses to replace a different one. The adapter never calls `forget` or `clear`. Use a single live writer per namespace. The two storage interfaces have no shared transaction.

Run `pnpm --filter @plaios/night-reflection test` from the workspace. Tests use temporary SQLite files, a memory fixture and a mocked clock. They cover restarts, opt-in and stop, evidence changes, scope, injection filtering, failures and retry safety.
