# Default Agent Loop

`@plaios/agent-loop` is the pluggable execution loop used by the dynamic runtime. It receives capability ids from the orchestrator, resolves them through discovery, and runs the configured AI provider with bounded function-call steps.

## Model selection

The host supplies the standard `model` and can resolve `economyModelInstance` to an optional `economyModel` provider. Use the instance ID of a configured System 2 component.

```yaml
- package: "@plaios/agent-loop"
  version: 0.3.3
  interface: agent-loop.agent
  instanceId: agent:default
  config:
    economyModelInstance: ai:light
```

Only `modelTier: "economy"` selects that provider. If it is absent, the loop uses the standard model. The same selection applies to tool loops and screenshot descriptions. A failed request never triggers a second provider call.

## Tools that are always offered

The orchestrator picks the capabilities for each request. `alwaysCapabilityIds` adds the ones that the owner should never miss, separated by commas. It replaces the default `memory.retrieval,agent-os.docs`, so repeat those two. A guest never receives them.

## Usage

Pass `onUsage` to `run` to receive additive reports with the model ID, call count, token counts when available and an `estimated` flag. Consume or close a stream to finish accounting. Each provider can report several model steps. The loop forwards those reports without adding another estimate. A provider that reports nothing gets one estimate for its invocation based on the input, instructions and observed output at roughly four characters per token. This fallback excludes images and hidden provider steps. Direct requests that finish without a model produce no model usage.

## Capability context and retries

Direct and model-driven executions use the input's channel, message ID, guest flag and attachments. Only `device`, `deviceId`, `room`, `messageThreadId`, `replyToMessageId` and `originalText` are copied from input metadata. The host sets this context independently of tool arguments. Guest turns use the guest policy and only the capabilities supplied by the host.

A direct request falls back to the model only if every selected capability reports an unrecognized command or unmatched device. A pending or denied approval, an exception or an uncertain change blocks further execution of that capability in the same run. When the host says that the approval concerns only that exact call (`details.onlyThisCall`), the other calls of the same tool can still go on, and each one goes through the gate. A model can retry a declared idempotent read after an ordinary failure.
