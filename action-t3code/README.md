# @plaios/action-t3code

Lets the PLAIOS agent drive T3 Code on your Mac over Tailscale: launch coding agents in your repos, follow their threads, list projects, clone repos, and open a project in the T3 Code desktop app ("apri il progetto voya").

It also keeps a [work diary](#work-diary): it reads the chats of your computers and remembers where each project stands.

## Setup

1. In T3 Code turn on Tailscale Serve (Settings), so the server is reachable at `https://<mac>.<tailnet>.ts.net`.
2. On the Mac, issue a token for PLAIOS:
   ```sh
   ~/.t3/bin/t3 auth session issue --subject mcp-client \
     --scope orchestration:read --scope orchestration:operate \
     --ttl 365d --label plaios --token-only
   ```
   Revoke it with `t3 auth session list` / `t3 auth session revoke <id>`.
3. Configure the package:
   - `T3_MCP_URL`: `https://<mac>.<tailnet>.ts.net/mcp`, or `http://<mac tailscale ip>:3773/mcp` when the server has MagicDNS off (the villa server does)
   - `T3_MCP_TOKEN`: the token (secret)
   - For `open_project`, configure the Mac with `host`, `user` and `privateKeyPath` or the corresponding `SSH_*` environment variables. With several Macs in `SSH_DEVICES`, set `T3_SSH_DEVICE` to an id or name.

Agents started with this token cannot go above `approval-required` mode: T3 asks you to approve edits.

### Full access

`t3 auth session issue` cannot raise that ceiling. For agents that run without approvals, get the token through T3's approval page instead, on the Mac:

```sh
node scripts/issue-token.mjs            # defaults to http://127.0.0.1:3773
```

Pick **full-access** on the page that opens; the script prints the token for `T3_MCP_TOKEN`. T3 limits these tokens to 30 days with no refresh, so run it again when it expires.

## Work diary

`t3code.diary` reads your T3 Code chats every hour and writes one note per project and day: where the work stands and what is left. Each note goes to PLAIOS Memory, so the agent recalls it when you talk about that project, and `read_work_diary` lists the latest ones. Ask "a che punto siamo?", or tell a scheduled job to read it before it writes to you.

The first reading looks back seven days. After that it reads only new messages, and the model runs only for projects with something new. It skips subagents and chats another agent started, unless you wrote in them.

Set it up:

1. The first computer uses `T3_MCP_URL` and `T3_MCP_TOKEN`, the same as above. `name` is what the notes call it.
2. For every other computer, issue a token there that can only read:
   ```sh
   ~/.t3/bin/t3 auth session issue --subject mcp-client \
     --scope orchestration:read --ttl 365d --label plaios-diary --token-only
   ```
3. List those computers in `T3_OTHER_MACHINES` (secret), as a JSON array:
   ```sh
   T3_OTHER_MACHINES='[{"name":"server","url":"http://127.0.0.1:3773/mcp","token":"..."}]'
   ```
4. Set `timezone`, for example `Europe/Rome`: it decides which day the work belongs to.

What you wrote and the last message of each run go to the `system2` model you assign to the diary. Passwords, keys, one-time codes and long tokens are hidden before that, by pattern, so do not rely on it for a secret in an unusual shape. A computer that is off is read the next time, and the page shows it.
