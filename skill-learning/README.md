# @plaios/skill-learning

Skill Learning turns repeated, successful tool sequences and follow-up corrections into short checklists. A new version stays in review until the owner activates it. A checklist can supply context for a matching request. It cannot grant permissions, execute a tool or change an approval policy.

## Host contract

Use interface `skill-learning.context`, instance `context:skill-learning`, with the exported `SkillLearningProvider`. One instance implements `ContextProvider`, `Capability` and `MainContributor`.

```ts
import { SkillLearningProvider } from "@plaios/skill-learning";

const skills = new SkillLearningProvider({ database, ownerId, events });
const fragments = await skills.contextFor(message);
// Pass the original request and advisory fragments to the normal agent loop.
await skills.recordTurn(message, answer, trace);
```

The host supplies a scoped `Database`, an optional `EventBus` and the optional `ownerId` from `AGENT_OS_USER_ID`. Bind the management bridge to an authenticated owner session. Without an owner the page exposes neither data nor actions. The authenticated turn or tool context supplies `userId`. Guests and anonymous messages have no access. Scheduled and proactive messages do not train skills.

Call `contextFor` before a turn and `recordTurn` once after it, using the same message ID, user, channel and session. The trace contains a distinct `runId` and ordered tool outcomes with `capabilityId`, `ok`, `durationMs` and optional `errorCode`. The plugin ignores the answer, arguments and raw results. Close it with `await skills.close()` before closing the database.

## Review and use

1. Complete the same ordered sequence of two to eight tools successfully twice. A correction in English or Italian immediately after one multi-step turn can also produce a proposal, within 30 minutes in the same session and channel.
2. Open **Skill Learning**. Inspect the observed steps, success count, average total tool time and three short instructions. Approve the exact version or dismiss it. A newer correction can supersede an unreviewed version. The previously active version remains unchanged until approval.
3. For relevant requests the host receives at most one advisory fragment. A match needs at least 60% overlap against the longer set of topic words from an observed example. The set of examples stops changing once proposed.
4. Use **Utile** or **Non utile** for explicit feedback. Pause, reactivate or roll back to an earlier approved revision from this page. Rollback requires the current version to match the one displayed.

The overall success rate counts observed runs of that exact sequence where every step succeeded. Revision counters start when a checklist was offered and the first tool matched. A partial run counts as an attempt. A full, ordered run with all steps successful counts as a success. No-tool turns do not count. Human feedback stays separate from these measures.

## Model capability and UI

`skills.manage` exposes `manage_skills`. All three fields are required. Pass `null` for unused values.

| Action | id | revision |
| --- | --- | --- |
| `list` | `null` | `null` |
| `suggestions` | `null` | `null` |
| `show` | skill ID | `null` |
| `pause` | skill ID | active version |
| `dismiss` | skill ID | pending version |

The tool returns scoped summaries. Approval, reactivation, rollback and voting are available only in the owner bridge. The default React export is `@plaios/skill-learning/web/context` with `@plaios/skill-learning/web/styles.css`. Pass `await skills.microfrontendData()` to the page. Its actions return a fresh snapshot. `mainSummary({userId})` provides counts and up to four pending workflows.

Optional events are `skill.proposed`, `skill.approved`, `skill.dismissed`, `skill.paused`, `skill.rolled_back` and `skill.feedback`. Each includes the user ID, opaque skill ID and revision number. Publication failures leave committed decisions intact.

## Storage and limits

The scoped `profiles` table contains one bounded row per user. Writes are serialized per user within one running instance. Use a single live writer for a namespace. Each profile holds up to 48 workflows, eight revisions per workflow, two example fingerprints per workflow, 16 recent sessions and 128 run fingerprints. At capacity, only unproposed workflows can be displaced. Tool identifiers are validated. Topic words, session keys and run IDs are hashed. Hashes of common words can be guessed, so treat this as private data. The database never receives raw message text, answers, tool arguments, raw error strings or generated code.

Corrections select from a fixed set of reviewable instructions. Unknown corrections request clarification. Suspicious text and unsafe identifiers are skipped. The matching rules are local heuristics and can miss paraphrases or associate similar tasks. The host remains responsible for authorization.

Run `pnpm --filter @plaios/skill-learning test` from the workspace. The fixtures use temporary SQLite files and cover restarts, scope, revision checks, feedback, prompt injection, cancellation and storage failure.
