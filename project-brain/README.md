# Project Brain

Project Brain reconnects a conversation with earlier work by the same user. It contributes
context alongside the configured PLAIOS memory and exposes the `project_brain` tool and a
management page.

## Enable the plugin

Add the following component to a host that supports the `context` interface and has a database.

```yaml
- package: "@plaios/project-brain"
  version: 0.1.4
  interface: project-brain.context
  instanceId: context:project-brain
  config:
    contextBudget: 2400
    historyLimit: 240
```

The host supplies a scoped `Database`, an optional `EventBus`, and the web identity in
`ownerId`. The plugin has no model, embedding service or network dependency.

## Examples

- “Per il progetto Atlas salva la decisione di distribuire la beta su invito.”
- “Riprendiamo Atlas. Che cosa avevamo deciso?”
- “Quando parlo di release candidate per Atlas ricordami di verificare il rollback.”
- “Metti in pausa il promemoria sul rollback.”

**Note** in the project page holds confirmed decisions and facts. **Promemoria** shows
triggers, cooldown and expiry. **Argomenti** opens related exchanges in chronological order.
Use the project selector and search field to filter the page. Removing a note or topic
requires confirmation in the page.

In chat, the capability id is `project.brain`. Its strict schema requires every field.
Use `null` for unused values.

```json
{
  "action": "remind",
  "project": "Atlas",
  "text": "Verify the rollback plan",
  "trigger": "release candidate",
  "expiresAt": null,
  "cooldownHours": 24,
  "id": null
}
```

| Action | Required values | Result |
| --- | --- | --- |
| `list` | None | Project names and counts, up to 20 recent topics, reminders |
| `show` | `project` | All saved entries for this project, none for a new name |
| `branch` | Topic `id` | Last 20 retained exchanges in chronological order |
| `fact`, `decision` | `project`, `text` | A saved entry. Repeating the same text and type reuses the entry |
| `remind` | `trigger`, `text` | Reminder, optionally restricted to a project, expiry and cooldown |
| `pause`, `resume` | Reminder `id` | Updated reminder state |
| `forget` | Entry or topic `id` | Deletes that entry or all retained exchanges in that topic |

Project names allow 64 characters, notes 600, trigger words 100 and reminders 220.
A user can save 250 entries including expired or paused reminders. Remove obsolete entries
to reclaim space. To change the timing of an existing reminder, remove it and create it again.

## How recall works

- The host calls `contextFor` before answering and `recordTurn` after a successful turn.
  Only identified, non-guest users contribute context. Proactive requests are skipped.
- A project is established by its saved facts, decisions or project-specific reminders.
  The longest matching project name wins for overlapping phrases. Matches ignore case and
  accents. A short follow-up can continue the latest topic in the same channel and session
  for two hours.
- Topic assignment compares meaningful words against the last three exchanges of each
  branch. Lookup searches all retained excerpts. A matching exchange can pull its immediate
  neighbors into the answer, which helps with replies such as “yes, use that one”. This is
  lexical matching and can miss paraphrases or link ambiguous wording.
- `contextBudget` accepts 256–12000 characters including labels and separators. Matching
  reminders have priority, then project notes ranked by relevance, then excerpts from up
  to two matching topics. The default budget is 2400 characters.
- A reminder matches when all trigger words appear as whole words in a new message.
  Project reminders also require that project. At most three matching reminders can enter
  the context. A reminder starts its cooldown when selected for the model. The adapter
  cannot verify whether the model subsequently mentioned it to the user. Timed notifications
  belong to a scheduler.
- A reminder expires after 90 days by default. Supply a future ISO timestamp with a time
  zone to change it. The default cooldown is 24 hours, adjustable from 1 to 8760.
  Pausing preserves the expiry and cooldown. An expired reminder must be recreated.

## Privacy and storage

All reads and writes use the identity supplied by the host. The capability has no owner
argument. The web bridge uses only the injected web identity and offers no actions when it is
missing. A user's stable id must match across channels for cross-channel recall. The host
remains responsible for authenticating access to its dashboard and outputs.

Each retained turn stores up to 480 characters each from the question and answer. The
plugin skips common credential patterns, its own management calls, and exchanges where it
offered a reminder. This is a best-effort filter. Avoid including secrets in conversations.
Set `historyLimit` to 0 to disable automatic excerpts while keeping explicit notes and
reminders. This hides old excerpts without deleting them. With a positive limit (1–1000,
default 240), the next recorded turn prunes excess rows. `forget` affects only the selected
Project Brain entry or topic. Other records, the original conversation and the host's
separate memory have their own retention policies.

Updates to one user are serialized in one plugin instance. Run one instance per database
namespace. Optional events carry only the user id and an action name
(`project.memory.changed`) or count (`project.reminder.matched`).

## Reproduce the checks

Run `pnpm --filter @plaios/project-brain test` from the workspace. The synthetic retrieval
check uses 12 Italian and English topics with 24 expected details, half in a brief follow-up.
At a 300-character budget it recovers 24 details with topic neighbors, 14 with independent
lexical ranking and 4 with recent history alone. Three unrelated requests return no context.
This evaluates retrieval on a small constructed fixture. It does not measure model answer
quality or performance on private conversations.
