# @plaios/claude-code

Claude as the PLAIOS model (`system2`), through the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk). The Claude Code sibling of `@plaios/codex`.

- **Credentials** come from the local Claude Code login or the configured secret. Run `claude` once under the account running PLAIOS to sign in. For API access, PLAIOS resolves `config.apiKey` from the plugin configuration or the manifest's `ANTHROPIC_API_KEY` binding.
- **Model:** `claude-opus-5-5` by default; any Claude model id or Claude Code alias (`opus`, `sonnet`) works. `effort` sets the effort level.
- **Isolation:** Claude Code's built-in tools, your `~/.claude` settings, CLAUDE.md, hooks and MCP servers are all off, and nothing is saved under `~/.claude/projects`. Claude only sees the request and the PLAIOS capabilities.
- **Tools:** capabilities run through the same JSON step protocol as Codex (one structured step per turn, final answers stream as they arrive). One Claude Code process serves the whole tool loop.

```yaml
- package: "@plaios/claude-code"
  version: latest
  interface: claude-code.ai
  instanceId: ai:claude-code
```

## CLI environment

The optional PLAIOS `Environment` service supplies only `HOME`, `PATH`, `TMPDIR`, `USER`, `SHELL`, `LANG`, `USERPROFILE`, `SYSTEMROOT`, `TEMP`, `TMP` and `CLAUDE_CONFIG_DIR`. The provider passes an explicit environment to the SDK and checks it again at process launch. Only the configured Anthropic key and SDK runtime markers are added. Host access tokens, admin variables, tracing headers and `NODE_OPTIONS` stay out of the CLI.

Standalone callers pass `apiKey` directly or supply an `Environment` with the local profile and executable path. Omitting `env` supplies no platform variables. The session indicator describes the selected method and does not verify the login.

```ts
import type { Environment } from "@plaios/core";
import { ClaudeCodeProvider } from "@plaios/claude-code";

export function createProvider(env: Environment, apiKey?: string) {
  return new ClaudeCodeProvider({ env, apiKey });
}
```

## Usage

Supply `onUsage` to `processInput`, `functionCall` or `processWithFunctions`. Each SDK result covers one turn, including structured tool steps. The provider reports differences between successive cumulative `modelUsage` counters, falling back to the per-turn `usage` field if needed. Inputs include cache reads and writes once. Thinking tokens are already part of the output. The turn's `num_turns` is counted once across all model reports. When available, the SDK model ID replaces the configured alias.

When counters are unavailable, `estimated: true` marks a proxy of roughly one token per four characters of user content and observed text or structured output. It excludes images, system prompts and hidden context. Consume or close streams to finish accounting. Reports contain only model ID, call and token counts and the estimate flag.
