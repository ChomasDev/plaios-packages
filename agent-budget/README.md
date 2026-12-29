# Agent Budget

`@plaios/agent-budget` 0.1.3 adds a private usage dashboard, a read-only agent tool and a Main summary. It works locally with the host's scoped database and event bus.

## Enable the plugin

Add the following component to a PLAIOS host that provides `database` and `events`. Set `AGENT_OS_USER_ID` in the host to enable the owner dashboard.

```yaml
- package: "@plaios/agent-budget"
  version: 0.1.3
  interface: agent-budget.action
  instanceId: action:agent-budget
  config:
    maxEvents: 5000
```

The host creates `AgentBudgetCapability({ database, events, ownerId?, maxEvents? })`. It subscribes to `turn.completed`, `capability.completed` and `capability.failed` at construction. Await `close()` to unsubscribe and drain pending writes. The host owns the database and event bus.

## Read and interpret usage

Ask “Quanto ho speso questo mese?” or call `read_agent_budget` (`agent-budget.read`) with `{"period":"month"}`. The available periods are `today`, `7d`, `30d` and `month`. They use UTC calendar days, including today. The monthly thresholds always cover the current UTC month.

- **History** shows active days. Turn metrics include latency, model and tool calls, input and output tokens, channel, model and tier. Each phase averages only measured samples. Turns that end before routing or model selection still count toward totals.
- **Plugin performance** counts completed and failed calls by capability ID. A completed call with `ok: false` counts as a failure. The table shows average duration and the 95th percentile using nearest rank.
- **Prices** come from the provider when it reports them (`costUsd` on each model row, list price with cache discounts included). Claude Code does. For other models, or to use your own contract, enter a rate: the exact model ID and both USD prices per million tokens, with up to six decimal places. A rate wins over the reported price and reprices retained history. Explicit zero means free. A model with neither, or with a missing token count, adds nothing to the estimate. A completely unpriced period has `estimatedCostUsd: null`.
- **Coverage** appears in `estimatedTurns`, `incompleteTurns`, `unpricedTurns` and `unpricedTokens`, the tokens left out of the cost. Token totals include the counts supplied by the host, including estimates. Cost estimates use integer arithmetic before conversion to USD. They do not represent provider invoices.
- **Monthly thresholds** for tokens and estimated USD are optional. Reaching either raises an alert in the report, dashboard and Main. Leave the field empty to disable that alert. The plugin never blocks requests or sends notifications.

## Turns using several models

The host can include `data.modelUsage` in a `turn.completed` event. Its type is `readonly TurnModelUsage[]` from `@plaios/core/domain`. Each row includes an exact `model` ID, `calls`, optional `inputTokens` and `outputTokens`, plus the booleans `estimated` and `incomplete`. A row remains incomplete if **any** call lacked a token count, even when later calls supplied both counts. A zero count is valid. An estimated count can still be priced when both sides are available.

The following example uses two models in one turn.

```json
{
  "channel": "web",
  "durationMs": 900,
  "ok": true,
  "model": "multiple",
  "modelTier": "standard",
  "modelCalls": 3,
  "toolCalls": 1,
  "inputTokens": 1000,
  "outputTokens": 250,
  "estimatedTokens": false,
  "modelUsage": [
    { "model": "small", "calls": 2, "inputTokens": 900, "outputTokens": 200, "estimated": false, "incomplete": false },
    { "model": "large", "calls": 1, "inputTokens": 100, "outputTokens": 50, "estimated": false, "incomplete": false }
  ]
}
```

At sample input/output rates of 2/4 USD per million for `small` and 10/20 for `large`, the turn costs 0.0026 + 0.0020 = 0.0046 USD. The totals include three model calls, one tool call and a single turn. If one model has no price or a call lacks counters (for example, an unmetered System 1 routing call), the turn counts the other models and adds one to `unpricedTurns`: the estimate is then a lower bound, labelled as partial.

- `models` groups by exact model ID across tiers. A turn contributes once to each participating model. The tier is `null` for mixed turns or inconsistent routes. Tool calls on mixed turns remain in overall totals because the event does not attribute tools to individual models. Avoid summing model rows to reconstruct totals.
- The host emits up to 32 named models and groups overflow or unsafe identifiers under `unknown`. The identifiers `unknown`, `multiple` and `none` cannot be priced. The budget accepts at most 64 rows per turn, merges duplicate model IDs and checks the sums against the top-level counters. Invalid breakdowns keep the turn totals and timing, with no attributed cost.
- Events and saved rows without `modelUsage` retain the legacy single-model calculation. Their original model split cannot be recovered. The existing JSON metrics column needs no migration.

## Storage and privacy

Each user retains up to `maxEvents` events across the three event types (default 5,000, range 1–20,000). Oldest events leave first. The dashboard warns at capacity since earlier usage may be missing. Repeated event IDs within the retained set count once. Collection starts when the plugin is active.

Only allowlisted identifiers, timing, outcome, counters and timestamps are stored. User and event IDs are hashed. Prompts, answers, arguments, errors, correlation IDs and arbitrary event fields are excluded. Producers must supply safe model, channel, tier and capability identifiers. Treat the local database and the host's management UI as private.

The tool uses the runtime user identity, rejects guests and refuses extra arguments. It cannot change settings. The owner bridge `microfrontendData()` exposes the current dashboard, `queries.usage(period)` and `actions.save(settings, period)`. Settings contain `rates` (entries with `model`, `inputPerMillion`, `outputPerMillion`), `monthlyTokens` and `monthlyUsd`. Use `null` to disable a threshold. Without an owner the bridge returns `{ configured: false }`. The React entry is `@plaios/agent-budget/web/action`.

## Verify

From the workspace root, run `pnpm --filter @plaios/agent-budget test`. Tests use scoped SQLite databases and synthetic events. No prices or network credentials are required.

`SystemAskOptions.onUsage` covers typed routing calls. The Jev adapter reports the SDK's model id and token counts. A generative fallback forwards the same callback to `functionCall`. If a provider omits a report the host records an incomplete call, so the estimate clearly indicates partial coverage.
