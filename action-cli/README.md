# @plaios/action-cli

Runs a command on the PLAIOS server as the host account. `mode` decides what it accepts:

| Mode | Accepts |
| --- | --- |
| `allowlist` (default) | Only `allowedCommands`, inside the workspace, with common unsafe arguments refused |
| `read-only` | Inspection commands on any path, only with arguments that read |
| `full` | Any command, shells included |

## Approval

The capability describes each call to the approval gate through `approvalSubject`:

- `readOnly` is true only for a known command with known arguments that change nothing. The rules are in `src/reads.ts`. Anything not listed there counts as a change. Printing hidden files, key files, databases and settings files is not a plain read, also through a link.
- `preview` is the full command line, for the owner to read.
- `scope` is what a permanent permission covers. For a script file it is the script with any arguments, and it holds the SHA-256 of the contents: once the script changes, the owner decides again. The files that a script loads are not part of it. For everything else, such as `bash -lc` or `python3 -c`, it is the exact command.

`@plaios/approval-center` uses this to start the commands that only read, and to ask the owner for the others. Without an approval gate `full` mode runs everything at once: install the gate before you choose it.

## Results

A command that ran always returns `exitCode`, `stdout` and `stderr`, also when it failed. `124` means that it reached `timeoutMs`, `127` that there is no such command. Only invalid input, a refused command and a cancelled call are errors.

A leading `~/` becomes the home folder.

## Limits

Only `PATH`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TERM`, `TZ`, `HOME`, `USER`, `LOGNAME`, `SHELL` and `XDG_RUNTIME_DIR` can enter the child process. A login shell can still load more from the files in the home folder. Keep the executable search path under operator control.

All modes run as the host account, and path checks cannot isolate a process from the filesystem or network. An approved command can read files and start other programs.
