# OpenRouter-compatible API input

`@plaios/openrouter-api` exposes PLAIOS through an
OpenAI/OpenRouter-compatible HTTP API. The adapter implements both
`InputInterface` and `OutputInterface`. Register the same instance as an input
and an output so concurrent HTTP responses remain correlated with their
originating requests.

```ts
import { OpenRouterApiInput } from "@plaios/openrouter-api";

const webApi = new OpenRouterApiInput({
  hostname: "127.0.0.1",
  port: 3000,
  apiKey: process.env.OPENROUTER_API_KEY,
  userId: process.env.OPENROUTER_API_USER_ID,
  models: ["agent-os"],
  onLog: (event) => console.log("[openrouter-api]", event),
});

os.boot({
  // ...
  input: [webApi],
  output: [webApi],
});
```

## Access and migration from 0.1

The host binds one identity to the API key. Set `OPENROUTER_API_KEY` and
`OPENROUTER_API_USER_ID` together for a trusted client. Give that key only to
that user. Every holder of the same key has the same identity and can access
the same threads. Rotate any previously shared key before binding it.

The host's `AGENT_OS_USER_ID` no longer supplies the API identity. For owner
access, explicitly set `OPENROUTER_API_USER_ID` to the owner's ID. When the
host supplies an `ownerId`, a different authenticated user gets a closed guest
turn. The adapter ignores the OpenAI `user` field and `previous_response_id`.

With a configured key, HTTP requests need `Authorization: Bearer <key>` and
OpenClaw clients must pass the key as a token or password during `connect`.
Invalid credentials fail before dispatch. Health checks and CORS preflight
remain public.

Without a key or a bound user, the adapter sends a closed `GuestPolicy` with
no capabilities or owner context. HTTP guests should send prior turns in
`messages` or `input` on each request. Guest WebSocket history stays on the
current connection. Bound sessions are scoped by transport, identity and thread.
Client session labels cannot select raw host sessions. Existing 0.1 sessions
start fresh after upgrading.

## Supported endpoints

- `POST /v1/chat/completions`
- `POST /api/v1/chat/completions`
- `POST /v1/responses`
- `POST /api/v1/responses`
- `GET /v1/models`
- `GET /api/v1/models`
- `GET /v1/models/{id}`
- `GET /api/v1/models/{id}`
- `GET /health`

Both regular JSON completions and `stream: true` server-sent events are
supported. Browser clients can use CORS. The default allows all origins, so set
`corsOrigins` explicitly for a deployed service.

Set `openClawCompatibility: true` to emit OpenClaw-owned model objects and to
accept OpenClaw's `x-openclaw-agent-id`, `x-openclaw-model`,
`x-openclaw-session-key`, and `x-openclaw-message-channel` headers. Configure
the advertised aliases through `models`, for example `openclaw`,
`openclaw/default`, and `openclaw/<agentId>`.
