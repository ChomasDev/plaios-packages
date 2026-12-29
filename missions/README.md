# @plaios/missions

Mission Control runs a bounded sequence of work in the background. It returns an ID immediately, checkpoints each verified result in the instance database and delivers a short outcome through the configured channel. You can keep chatting while the input worker runs.

## Try it with a personal list

1. Install Personal lists and Mission Control. Use the same user ID in the web dashboard and Telegram.
2. Ask “Aggiungi pane e latte alla lista Spesa.”
3. Ask “Segui la lista Spesa in background e avvisami appena non rimane nulla da comprare.” In the dashboard choose **Nuova missione**, enter the goal, select **lists.manage:show** and enter **Spesa**. The prefilled check expects the numeric value `0` at `open.length`.
4. While the mission is active, ask “Ho preso pane e latte, spuntali.” The next check verifies the empty list and the owner receives the result.

The default policy tries six times within roughly eight minutes. A longer deadline alone does not increase that budget. “A che punto è la missione?” shows the current step, attempts, last numeric or boolean observation and next check.

## Install

Add this component under `components` in `plaios.yaml` alongside a persistent database such as `@plaios/sqlite`, capability discovery and at least one permitted target.

```yaml
- package: "@plaios/missions"
  version: 0.1.2
  interface: missions.input
  instanceId: input:missions
  config:
    outputChannel: telegram
    allowedCalls: t3code.control:read_thread,lists.manage:show,lists.manage:list
    maxAttempts: 6
    retrySeconds: 15
    timeoutSeconds: 30
```

Keep a single live worker per database namespace and keep the instance ID stable across upgrades. The host starts the input and registers the same instance as the capability `missions.manage` (function `manage_missions`). A stopped worker can store plans for the next start.

The runtime supplies the user ID. The dashboard, home summary and outbound notifications are limited to its configured owner. Without an owner the dashboard exposes no personal data or actions. Other identified users can inspect only their own missions through the tool. A private Telegram sender mapped to `alice` via `TELEGRAM_USER_ID_MAP=123456789:alice` can share work with the same web owner `AGENT_OS_USER_ID=alice`. Use a private destination for notifications.

## Tool contract

```json
{
  "action": "create",
  "id": null,
  "goal": "Controlla se la spesa è completa",
  "deadline": null,
  "dependsOn": null,
  "waitFor": null,
  "steps": [
    {
      "title": "Spesa completata",
      "capabilityId": "lists.manage",
      "inputJson": "{\"action\":\"show\",\"listName\":\"Spesa\",\"items\":null}",
      "path": "open.length",
      "equals": 0
    }
  ]
}
```

- Use `list` for active and recent missions, then `get`, `pause`, `resume` or `cancel` with the returned ID. Supply null for unused tool fields. Every new create requires a fresh call ID. Replaying a run and call ID returns the existing mission, even after closure.
- Use one to eight fixed steps. A successful response must contain the expected value at the dotted path within `CapabilityResult.data`. Number, boolean and string comparisons are exact. Paths use own data properties, including array indexes and length. No expressions run.
- Optional `dependsOn` holds up to eight existing mission IDs for the same user. A failed prerequisite closes the dependent mission. The default deadline is one hour. Use an ISO timestamp with time zone up to 30 days ahead.
- Optional `waitFor` can be `{"type":"research.changed","source":"input:research","correlationId":"watch-id"}` when an event bus is installed. It must match all three fields and the user. Event payloads never supply tool arguments. A received match is durable. Live events emitted while the worker is stopped can be missed.
- Up to 25 active missions per user share four execution slots. Recent results fill the rest of the 50-entry dashboard. The home summary uses the same window.

## Permitted operations and approvals

`allowedCalls` is a comma-separated list of exact capability IDs. Append `:action` for a dispatcher. The dashboard shows eligible installed operations and offers fixed argument forms for T3 reads and personal lists. Other operations accept a JSON object with the selector supplied by the form.

A target must declare `execution.idempotent`, the specific action in `execution.idempotentActions`, or `execution.requiresApproval`. For example, an installed `reports.create` capability declaring `requiresApproval: true` can be added to `allowedCalls`. A step can pass `{"project":"voya"}` and verify `saved` equals boolean `true`. Only add trusted capabilities with narrowly defined inputs. An idempotent API can still charge for every attempt.

The worker uses the injected discovery and original user ID. The host must enforce the approval gate for sensitive operations. It checks the manifest, version and retry policy again before dispatch. Credentials, identity overrides, privileged commands, recursive missions and wildcard operations are rejected. Goals, events and returned text cannot rewrite a plan. The database holds fixed arguments. Tool responses and notifications omit those arguments, raw target results and provider errors.

An approval request moves the mission to `approval`. Decide in the approval panel. A grant wakes the worker to submit the exact same input through the gate. A denial closes the mission. Without the event bus, use **Resume** after approval. Restart also rechecks pending approvals. The mission cannot grant itself access.

## Recovery and results

- The worker writes `running` before dispatch. After interruption only idempotent steps can retry. A missing confirmation for a non-idempotent step ends in `uncertain`. Inspect the external system before creating another mission.
- Only a successful comparison advances the checkpoint. Retryable errors, timeouts and failed comparisons use exponential backoff for idempotent operations, with 1–20 attempts and 1–300 seconds of initial delay. Delay is capped at five minutes. Per-call timeout is 1–300 seconds and respects the earlier capability timeout and deadline.
- Pause preserves checkpoints. A non-idempotent call in progress cannot be paused. Cancel stops future work and requests cancellation of the current call. A target that has already acted or ignores cancellation may still complete.
- The worker emits `mission.approval`, `mission.verified`, `mission.failed`, `mission.expired` and `mission.uncertain` when events are available. Notifications are best effort and use the host's direct notification path. The durable dashboard remains the record of the result.

## Development

```sh
pnpm --filter @plaios/missions... build
pnpm --filter @plaios/missions typecheck
pnpm --filter @plaios/missions test
```

Tests use SQLite, in-memory discovery, a clock and local capability doubles. A simulated T3 reader exposes a boolean at `data.tests.passed`. Choose a field your real T3 reader actually returns. No T3, Telegram or external report service is contacted.
