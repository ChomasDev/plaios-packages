# @plaios/codex

Codex AI capability for PLAIOS. It implements the provider-neutral `AIProvider` contract, including text and image inputs, structured function calls, capability execution loops, cancellation, and timeouts.

By default the provider starts one Codex `app-server` lazily and keeps it alive across requests. Runtime reloads close it cleanly, and an unexpected exit is restarted on the next request. Set `persistentProcess: false` only when compatibility with an older Codex CLI is required.

For a single unambiguous state-changing capability call, Codex can generate a natural confirmation together with the tool arguments. PLAIOS emits it only after the capability reports success, avoiding a second model round-trip. Reads, failures, delayed sequences, and multi-step requests continue through the result-aware loop.

## Install

```bash
pnpm add @plaios/codex --registry http://localhost:4873
```

Or open the Store in `plaios start` and choose **Install**. PLAIOS discovers the `codex.ai` interface and creates its configuration automatically.

## Configuration

The safe defaults are `read-only` sandboxing, `never` approval policy, disabled network access, and disabled web search. PLAIOS resolves the secret `config.apiKey` from the plugin configuration or the manifest's `CODEX_API_KEY` binding. Leave it unset to use a local Codex login under the account running PLAIOS.

```yaml
- package: "@plaios/codex"
  version: 0.1.12
  interface: codex.ai
  instanceId: ai:codex
  config:
    model: gpt-5.6-sol
    sandboxMode: read-only
    approvalPolicy: never
    networkAccessEnabled: false
    webSearchMode: disabled
```

## Runtime

Both the persistent server and the per-request SDK receive an explicit environment. The optional PLAIOS `Environment` service supplies only `HOME`, `PATH`, `TMPDIR`, `USER`, `SHELL`, `LANG`, `USERPROFILE`, `SYSTEMROOT`, `TEMP`, `TMP` and `CODEX_HOME`. The provider adds its configured key and Codex adds its runtime markers. Other host credentials, admin variables and `NODE_OPTIONS` stay out of the child process.

Standalone callers pass `apiKey` directly or provide an `Environment` with the home directory and executable path for their local session. An omitted `env` supplies no platform variables. The session indicator describes the selected login method and does not check whether the login is valid.

```ts
import type { Environment } from "@plaios/core";
import { CodexProvider } from "@plaios/codex";

export function createProvider(env: Environment, apiKey?: string) {
  return new CodexProvider({ model: "gpt-5.6-sol", env, apiKey });
}
```

The package also exports `@plaios/codex/web/ai`, a management microfrontend for settings, provider status, and the effective security boundary.

## Usage

Supply `onUsage` to `processInput`, `functionCall` or `processWithFunctions`. Each Codex turn reports one call, including a structured tool step. A confirmation that finishes after the tool succeeds needs only that step.

The provider reads SDK `usage` or the streamed `turn.completed` event. With the persistent server it subtracts earlier thread totals from the latest `thread/tokenUsage/updated` snapshot, using the last counts if totals are unavailable. Cached input and reasoning are already included in the respective totals. Reports use the resolved model ID when available and otherwise the configured ID.

If counters are missing, the provider estimates missing values from prompt and observed response lengths at roughly four characters per token and sets `estimated: true`. Images and hidden context are excluded from this proxy. Consume or close streams to finish accounting. Reports contain only model ID, call and token counts and the estimate flag.
