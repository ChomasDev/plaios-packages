# @plaios/events-local

Deliver application events between trusted components in one PLAIOS runtime. The **Local events** page shows recent deliveries and failures. The provider keeps no database, files, replay queue or payload history.

## Setup

Choose **Local events** in setup or add this entry under `components` in `plaios.yaml`.

```yaml
- package: "@plaios/events-local"
  version: 0.1.0
  interface: events-local.events
  instanceId: events:main
  config: {}
```

The host creates one `LocalEventBus({ ownerId })` per runtime and injects `provider.scope(instanceId)` as `events` into consumers that declare `required: [events]` or `optional: [events]`. Only the host holds the provider. A scope exposes two methods, `publish` and `subscribe`. Its source stays fixed even if the caller passes a different `this`. Direct provider publications use `events:main`.

## Publish and subscribe

Consumers use `EventBus` from `@plaios/core`. For example, a component can announce a completed check and another can update a counter for that owner.

```ts
import type { EventBus } from "@plaios/core";

async function reportCheck(events: EventBus, userId: string, runId: string) {
  await events.publish({
    type: "check.completed",
    userId,
    correlationId: runId,
    data: { ok: true },
  });
}

function watchChecks(events: EventBus, ownerId: string, increment: () => void) {
  return events.subscribe("check.completed", (event) => {
    if (event.source !== "action:checks" || event.userId !== ownerId) return;

    if (event.data.ok === true) increment();
  });
}
```

Keep the unsubscribe function returned by `watchChecks` and call it in the component's `close()` hook. A scope identifies a publishing component. All matching subscribers in this runtime can receive the event, including its data. Check `source`, `userId`, the expected correlation ID and the shape of any fields before acting. Enforce permissions separately. Only trusted plugins should receive a scope.

### Application events

The bus emits no events of its own. Producers define their event types and payloads. These examples apply when the corresponding components are installed.

| Type | Meaning | Fields in `data` |
| --- | --- | --- |
| `approval.granted`, `approval.denied` | An owner responded to an approval request. Recheck authorization before acting. | `approvalId` |
| `project.memory.changed` | A project memory operation completed. | `action` |
| `project.reminder.matched` | Project reminders matched the current request. | `count` |
| `mission.verified`, `mission.failed` | A mission reached a terminal state. Its ID is the `correlationId`. | `status`, `steps` |
| `github.changed` | A watched workflow failed or recovered. | `watchId`, `failures`, `recoveries` |
| `research.changed` | A research watch found new sources. | `watchId`, `newSources` |

### Event fields

| Field | Contract |
| --- | --- |
| `type` | Required case-sensitive event name. Use static names such as `project.memory.changed` or `approval.granted`. |
| `userId` | Optional owner of this fact. Omit only for runtime-wide events. |
| `correlationId` | Optional opaque reference shared by related facts. |
| `data` | Optional plain JSON object. Defaults to `{}`. |
| `id`, `at`, `source` | Added by the provider. Every subscriber receives the same UUID, ISO 8601 UTC timestamp and host-assigned source. |

Names and sources are 1–128 ASCII characters. Each segment starts with a letter or digit and can contain letters, digits, underscores and hyphens. Separate segments with `.` or `:`. User and correlation IDs must be nonempty strings of at most 256 UTF-16 code units without leading or trailing whitespace, control characters or formatting marks. IDs are compared exactly.

The provider accepts four input fields only. Event data is limited to 16 KiB of UTF-8 encoded JSON, 1,024 values and 12 levels including the root. Use finite numbers, booleans, strings, null, plain objects and dense arrays. Omit missing fields. Accessors, proxies, serialization hooks, cycles, hidden properties, symbols and the keys `__proto__`, `constructor` and `prototype` are rejected. Keep text from private conversations, credentials, raw tool input and output, and model internals out of events. Use static metadata and small application facts.

### Delivery and shutdown

- Each subscription matches a single exact type or `*` for all events. Duplicate registrations are independent. Unsubscribe is idempotent.
- Publishing captures data and matching registrations immediately. Delivery starts in a microtask in registration order. A subscriber removed before its turn is skipped. Each callback receives its own deep copy.
- Handlers run concurrently. `await publish(...)` waits for all started handlers to settle. A throw or rejected promise counts as a failed delivery. Other handlers still run and the publisher resolves. There are no retries. A handler that never settles keeps its own publication pending.
- A handler can await another publication. Async descendants share an allowance of 128 events per root and a maximum chain depth of 8, counting the root. Independent roots have separate allowances. Await or catch each publication. A limit violation rejects with `EventBusError.code === "EVENT_CHAIN_LIMIT"`.
- Invalid input rejects before dispatch. Invalid subscriptions and sources throw synchronously. `close()` immediately clears registrations, counts and recent metadata and skips queued deliveries. Already running callbacks can finish, but cannot update the cleared log. Old views reject further use with `EVENT_CLOSED`. Reload creates a fresh provider.

## Owner visibility

The activity log keeps the last 100 visible events, newest first. It includes runtime-wide events and events for the host-injected `ownerId`. With no owner configured, only runtime-wide events appear. Other users' events do not affect the log, its capacity or its counts. The host must authenticate access to the owner's management page.

**Aggiorna** calls the read-only `queries.refresh()` bridge. It accepts no owner selector. The page shows the time, source, type and counts of successful, pending and failed deliveries. **Mostra solo gli errori** filters the current log. Totals cover all visible publications since startup. One event can have zero or many deliveries. The log retains no user IDs, correlation IDs, data or exception text.

`mainSummary({ userId, signal })` returns the same totals and at most five recent entries. A different user gets an empty summary when an owner is configured. A recent failure takes precedence over pending activity in the status.

## Local checks

Run these commands from the workspace root with dependencies installed and the shared microfrontend built. The tests use Node's test runner and React server rendering with no network or external services.

```sh
pnpm --filter @plaios/events-local typecheck
pnpm --filter @plaios/events-local test
pnpm exec eslint packages/events-local
```
