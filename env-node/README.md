# @plaios/env-node

Node.js providers for the PLAIOS `Environment` contract. The composite provider
uses the first provider that has a value. Its default order is process, then dotenv.

## Managing variables

The dotenv panel lists names from `.env` and the optional `.env.example`.
Set `filePath` and `exampleFilePath` to use other paths. The example file
suggests names and never supplies values. You can also add a new name directly.
Use letters, digits and underscores, starting with a letter or underscore.

- Every stored value stays on the server. The panel shows only names, sources
  and whether a value is set. The process panel shows a count only.
- Process overrides are read-only. Blank edits preserve the existing value.
  Passing `null` to the update bridge removes a local assignment.
- The map panel is read-only. The composite panel offers the same editing
  controls as dotenv when it has a direct dotenv provider.
- The host reserves `PLAIOS_ADMIN_*` in every letter case. The providers
  exclude those keys from lookups, status and counts. Edits to those names
  are rejected even when the file already contains them.

Reload the runtime after saving to apply new values to existing components.

## File updates

Within one process, edits to the same file are queued and reread the file
before applying changes. A save preserves unrelated lines, flushes a private
temporary file (mode `0600`) in the same directory and renames it into place.
The editor refuses linked or non-regular destinations. Use a project directory
controlled by the runtime user. Avoid simultaneous writers in other processes
because the queue is local to this process.

## Installation

Install from the AgentOS Store or use the local registry.

```bash
pnpm add @plaios/env-node --registry http://localhost:4873
```
