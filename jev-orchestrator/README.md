# @plaios/jev-orchestrator

PLAIOS routes the latest user request with System 1 and retries with System 2 if the first system is missing or fails. The decision includes the requested output channel, any acknowledgement, the capability IDs and whether memory extraction should run after delivery. A cancelled turn stops before fallback.

## Configuration

| Option | Default | Effect |
| --- | --- | --- |
| `timeZone` | `Europe/Rome` | IANA time zone for exact local clock and date questions. An invalid zone fails at startup. |
| `routingCandidateLimit` | `8` | Number of tools assessed in detail in a catalog of 24 or more. Accepts integers from 1 through 24. |
| `maxCapabilities` | `50` | Final tool budget. Set to zero to disable tool selection. |

## Local answers and reads

The router checks remembered protocols first. Exact Italian requests such as “Che ore sono?” and “Che giorno è oggi?” return `directText` in the configured time zone. A question about another city or a combined request continues to normal routing.

A natural-language capability can opt into a single read by declaring both `direct` and `direct-read` and implementing the pure `canHandleReadOnly(text)` predicate. It should recognize only requests it can answer without a state change. Execution must independently check the same input. Exactly one match can bypass classification. The host still executes the capability with the normal policy and approval checks. Tools marked `requiresApproval` never take this shortcut.

Local shortcuts exclude guest, proactive, cross-channel, forwarded, attached and protocol turns. A normal model-assisted protocol can still select a direct tool. On a regular turn a high-confidence direct vote requires a single-step request, the original output channel and no additional recovered tool.

## Tool selection and fallback

Below 24 tools, both systems see all candidates. For larger catalogs the router searches discovery using the current request. A short follow-up can use the preceding user turn to fill remaining slots. The router includes up to ten conversation turns for context.

A single additional choice lists the IDs and function names of the remaining tools. It can recover one missed tool, including when the search index returns no hits. Recovered tools use normal generation. The router checks every ID against the registered catalog and sends no tool input or output schemas during classification. The compact choice still grows with the number of registered IDs.

If both systems fail, only the bounded candidate set goes to the agent loop. The fallback keeps the explicit Telegram destination or configured proactive output. It does not expose provider errors.

## Model selection and memory

A short inline summary such as “Riassumi in due righe” followed by a colon and the source text can request `modelTier: economy`. The request must fit in 2,000 characters, stay on the original channel and require no tools, multi-step work or memory proposal. The host falls back to its standard model when no economy model is configured.

The normal router still scores lasting facts and preferences. When requested, `proposeMemory` uses System 2 after the response to extract up to eight facts, dated events and named people.

## Local checks

Run `pnpm --filter @plaios/jev-orchestrator test`. Tests use simulated systems, a fixed clock for date checks and no live API.
