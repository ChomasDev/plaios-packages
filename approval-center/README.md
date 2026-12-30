# @plaios/approval-center

Review sensitive PLAIOS calls in the owner dashboard. A pending call stops before execution. The owner answers **Solo questa volta**, **Sempre** or **Rifiuta** on the home, in the chat or on the page of the plugin. Main then runs the call that was waiting and lets the agent go on.

## Setup

Add the following component alongside the runtime's persistent database provider. Keep the instance ID stable so restarts use the same storage namespace.

```yaml
- package: "@plaios/approval-center"
  version: 0.2.0
  interface: approval-center.approvals
  instanceId: approvals:main
  config:
    ttlSeconds: 600
    protectedCapabilityIds: "custom.transfer,custom.delete"
```

Set `AGENT_OS_USER_ID` in the host to the authenticated owner's ID. The runtime injects `ownerId`, a scoped `Database` and an optional `EventBus`. The plugin has no network client or independent login. The host must authenticate access to both bridge data and bridge actions, prevent model access to the management endpoints, and supply trustworthy user IDs and guest flags. The host administrator and database are trusted.

Without an owner, protected calls are denied and the dashboard has no controls. Guest, anonymous and different users cannot create or consume approvals. Session IDs, model arguments, conversation text and approval IDs never substitute for identity.

## Review a request

1. Read the action. When the capability can describe it (see `approvalSubject` below), the page shows the exact command. Otherwise only the kind of operation appears: match the request ID and the short fingerprint with the ones in your conversation, and deny a request that you do not recognize.
2. Choose **Solo questa volta**, **Sempre** or **Rifiuta**. The first response is final. A denial blocks identical retries until the original deadline.
3. A single grant is bound to the same tool, version, user and arguments, and it can be spent once. Main spends it by running the call that was waiting. Calls that Main does not hold, such as those of a voice conversation, have to be repeated with the same parameters.

**Sempre** appears only when the capability says what it would cover, and the page repeats it in words. It also releases the other waiting requests that it covers. **Permessi permanenti** lists every permission with its last use. **Revoca** takes it back at once.

The deadline starts at the initial request. `ttlSeconds` accepts integers from 1 to 86400 and defaults to 600. Refreshing, retrying or granting never extends the deadline. The page loads the 50 most recent decisions and expirations. **Used** means the grant has been spent. Execution can still fail or be cancelled.

## Policy

`manifest.execution.requiresApproval: true` always requires approval. The optional `protectedCapabilityIds` setting adds exact IDs to the policy, including any otherwise exempt read. Supply a comma-separated string or an array of IDs. The built-in rules apply even when this option is empty.

| Protected family | Verified exceptions |
| --- | --- |
| `ssh.*` | `ssh.control` with `list` or `status` |
| `cli.*` | Calls that `@plaios/action-cli` itself recognizes as plain reads |
| `desktop.*` | `desktop.control_mac` with `screen` |
| `t3code.*` | `t3code.control` with `list_projects`, `list_threads` or `read_thread` |
| `home-assistant.*` | `home-assistant.control` with `get_states`, or a host-verified direct read by `home-assistant.jev` |
| `whatsapp.*` | None. This includes external sends. |
| `gods-eye-view.open` | None. It can open a view on a paired machine. |

In every protected family a call passes when the capability answers `readOnly: true` for those exact arguments. The host asks the installed capability. Input fields, context metadata and the model cannot set it. `requiresApproval`, `protectedCapabilityIds`, `home-assistant.jev` and `gods-eye-view.open` ignore it.

Unknown actions in protected families require review, including raw T3 tool calls. Other IDs, including ordinary Telegram messages, pass through unless explicitly protected. Add third-party tools with sensitive side effects by their manifest IDs.

## Runtime contract

`ApprovalCenter` implements `ApprovalGate` and `MainContributor`. The host calls `authorize({ manifest, context, input, verifiedRead, subject })` before executing a capability. Only `allowed` may execute, with the exact input supplied for authorization. The host must set `verifiedRead` itself only for a trusted direct-read capability whose predicate accepted the exact text. This exception is restricted to `home-assistant.jev`. Neither input fields nor context metadata can set it.

The only owner controls are `microfrontendData().actions` after awaiting the dashboard. They expose `refresh()`, `grant(id)`, `always(id)`, `deny(id)` and `revoke(permissionId)`. The home offers the same answers to the owner through `settleHomeItem`. There is no model-callable approval tool. Main receives a read-only summary scoped to the owner.

After persisting an owner response, the optional event bus receives `approval.granted` or `approval.denied` with `userId` and `data.approvalId`. A publication failure reports a warning and leaves the decision intact. A permanent permission publishes one `approval.granted` for each waiting request that it covers. Expiry and consumption do not publish owner responses.

## Storage and privacy

The plugin stores random request IDs, owner and capability IDs, timestamps, status, a bounded description and a SHA-256 fingerprint. The digest covers the user, capability ID, function name, version and canonical JSON input. Object key order is irrelevant. Array order, value types and string contents are significant. Invalid JSON values are refused. The owner UI receives only the first 12 hexadecimal characters of the digest. The summary uses known operation names and parameter counts. Without a description from the capability, no commands, messages, credentials, argument keys or values are retained.

A described call is different: the owner has to read it, so its exact text stays in the `details` table for 30 days. A permanent permission keeps its label until you revoke it, with a SHA-256 of what it covers. A secret written in a command line is stored with it. Characters that can hide or reorder text appear as `\u{…}`.

A fingerprint is deterministic, so protect the database against offline guessing of predictable inputs. The plugin cannot redact other host logs or the conversation. History stays in the scoped database. Expired requests are archived on dashboard access or the next matching call.

SQLite enforces one outstanding request per owner and fingerprint and one response per request ID. A conditional delete must remove exactly one live request before a grant can be used, even across connections. A crash after that delete can spend a grant without executing its action. A fresh request then requires a fresh decision.

## Development

From the workspace root with dependencies and workspace providers built, run the following commands. The tests use local SQLite databases, simulated time, independent connections and server-rendered React. No network service or credentials are required.

```sh
pnpm --filter @plaios/approval-center typecheck
pnpm --filter @plaios/approval-center test
```

### Mixed operations and image attachments

Main resolves `execution.approvalUnless` before calling a gate. For example, `{ field: "operation", values: ["list", "get"] }` requires approval for all values other than the two exact reads. The field can be `operation` or `action`. A missing field or unknown operation requires approval. An explicit `requiresApproval: true` and the gate's protected ids take precedence. The host also enforces `execution.ownerOnly` independently for every call.

For tools declaring `attachments.read` the host fingerprints the ordered image snapshots. The approval provider sees only an optional `attachmentDigest`. Main does not hold a call with images: ask again with the same images in the same order to spend the grant. Dropping, reordering or replacing an image requires another decision. The tool receives a revocable reader after authorization.
