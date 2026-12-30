# @plaios/personal-crm

Personal CRM is a private address book for relationship context, manual conversation history and dated commitments. Open the dashboard to see overdue follow-ups and the next seven days in deadline order. The plugin never contacts anyone, sends notifications, reads messages or schedules background jobs.

## Setup

Choose **Personal CRM** in setup or add this entry under the host's components alongside a database provider.

```yaml
- package: "@plaios/personal-crm"
  version: 0.1.3
  interface: personal-crm.action
  instanceId: action:personal-crm
```

The host instantiates `PersonalCrmCapability` with `database`, optional `ownerId` from `AGENT_OS_USER_ID` and optional `events`. Keep the instance ID stable so the scoped database stays the same.

Chat records follow the runtime's `userId` across sessions. Guests and unidentified callers are denied, including web sessions without an ID. The tool rejects identity fields in the input. The trusted web dashboard only uses `ownerId`. Without a configured owner it exposes no contacts or actions. Use the same ID for your personal chat and web owner only if those identities should share records. Protect the host, its database and the destination chat.

## Try it

- “Add Jordan Lee to my contacts. We met at the product showcase in Turin.”
- “Log that I spoke with Jordan this morning about the shortlist.”
- “I promised Jordan a draft by 15 January 2027 at 14:00 Rome time. Save the follow-up.”
- “Who should I follow up with this week?”
- “Move the draft deadline to 18 January at the same time.”
- “Mark the draft complete. Jordan confirmed receipt in person.”

## Tool API

The `personal.crm` capability exposes `manage_personal_crm`. The strict model schema uses `null` for unused fields. Direct callers and the web bridge can omit unused fields. Use the exact IDs returned by the tool. Different people may have the same name.

| Action | Inputs and result |
| --- | --- |
| `list` | Return contact summaries with IDs, names, context and last edit time. |
| `search` | Provide `query` to search names, context, interactions, commitments and outcomes. Matching ignores case and Unicode composition. |
| `show` | Provide `contactId` to read the full profile, interactions and open or completed commitments. |
| `create` | Provide `name` and optional `relationshipContext`, returned as `contact.context`. |
| `update` | Provide `contactId` and one or both profile fields. Empty context clears the previous text. |
| `interact` | Log `note` on a `contactId`. Optional `occurredAt` defaults to now. Future interactions are rejected. |
| `follow_up` | Add a commitment with `contactId`, `note`, `dueAt` and optional `responsible` of `me` (default) or `contact`. |
| `priorities` | Return overdue and next seven days' open commitments in deadline order. Later commitments remain visible on their contact. |
| `snooze` | Give `contactId`, `followUpId` and a later future `dueAt`. Each change preserves both deadlines and a timestamp. |
| `complete` | Give both IDs and optionally a `note` for the outcome. A closed commitment stays in history and cannot be snoozed. |

Supply ISO dates with time and UTC offset, for example `2027-01-15T14:00:00+01:00`. The dashboard uses the browser's local time and converts to UTC for storage. The next seven days are a rolling 168-hour interval. Names allow 120 characters, context and interaction notes 4,000, commitments and outcomes 1,000, and searches 200.

The result contains `{ contact }` for edits and full profiles, `{ contacts }` for lists and searches, or `{ priorities }`. The owner dashboard, exported from `@plaios/personal-crm/web/action`, uses `microfrontendData()` with `contacts`, `priorities`, `actions.apply(input)` and `actions.refresh()`. The read-only `mainSummary({ userId })` includes counts and up to five priority names and deadlines. It omits notes and relationship context.

## Events and persistence

Only `list`, `show`, `search` and `priorities` are marked safe to repeat automatically. The host still controls which actions a mission may use.

For example, a mission can wait for `crm.follow_up.completed` from `action:personal-crm` with the exact follow-up ID. If the host allows `personal.crm:priorities`, a subsequent read can verify `priorities.length`. Use the actual instance ID as the source if you renamed it.

A scoped bus can receive `crm.contact.created`, `crm.contact.updated`, `crm.interaction.logged`, `crm.follow_up.created`, `crm.follow_up.snoozed` and `crm.follow_up.completed`. Events contain the user ID and a random `correlationId` for the contact or follow-up. They contain no names, notes, deadlines or outcomes. Each contact and its history are stored together. Edits are serialized per user within one running instance. Event delivery failure leaves the database change intact.

## Development

```sh
pnpm --filter @plaios/personal-crm typecheck
pnpm --filter @plaios/personal-crm test
```

Tests use SQLite and React server rendering. They run without external services.
