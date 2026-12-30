import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { ApprovalCenter } from "../dist/src/index.js";
import ApprovalPage from "../dist/web/approvals/index.js";

const component = {
  kind: "approvals",
  instanceId: "approvals:main",
  id: "approval-center.approvals",
  config: {},
};

function render(data) {
  return renderToStaticMarkup(createElement(ApprovalPage, { component, data }));
}

test("the owner page renders live actions, a short fingerprint, expiry and history", async (t) => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());
  const database = provider.scope(component.instanceId);
  const center = new ApprovalCenter({ database, ownerId: "owner" });
  const call = {
    manifest: { id: "ssh.control", name: "control_remote_computer" },
    context: { userId: "owner" },
    input: { action: "exec", command: "hidden-command" },
  };
  const { approvalId } = await center.authorize(call);
  const initial = await center.microfrontendData();
  const page = render(initial);
  assert.match(page, /Richieste in attesa/);
  assert.match(page, /Solo questa volta/);
  assert.match(page, /Rifiuta/);
  assert.match(page, /Scade/);
  assert.match(page, /Quando approvi parte subito/);
  assert.doesNotMatch(page, />Sempre</, "nothing says what it would cover");
  assert.match(page, /Esegui un comando di shell · 2 parametri nascosti/);
  assert.doesNotMatch(page, /Run a shell command|parameters hidden/);
  assert.ok(page.includes(approvalId));
  assert.ok(page.includes(initial.pending[0].fingerprintPrefix));
  assert.doesNotMatch(page, /hidden-command/);

  await initial.actions.grant(approvalId);
  assert.match(render(await center.microfrontendData()), /Approvata/);
  await center.authorize(call);
  const next = await center.authorize(call);
  await initial.actions.deny(next.approvalId);
  const history = render(await center.microfrontendData());
  assert.match(history, /Nessuna richiesta da approvare/);
  assert.match(history, /Rifiutata/);
  assert.match(history, /Partita/);
  assert.match(history, /Com’è andata lo leggi nella chat/);
  assert.doesNotMatch(history, /Solo questa volta|hidden-command/);
});

test("unconfigured and unavailable owner dashboards expose no decision controls", () => {
  for (const data of [undefined, { configured: false, pending: [], history: [], permissions: [] }]) {
    const page = render(data);
    assert.doesNotMatch(page, /<button/);
    assert.match(page, /Caricamento|AGENT_OS_USER_ID/);
  }
});

test("a stale open dashboard removes expired controls and shows the request in history", () => {
  const page = render({
    configured: true,
    pending: [{
      id: "expired-row",
      description: "Run a server command",
      fingerprintPrefix: "1f78b2fd569e",
      capabilityId: "cli.run-command",
      createdAt: 1,
      expiresAt: 2,
    }],
    history: [],
    permissions: [],
  });

  assert.match(page, /Nessuna richiesta da approvare/);
  assert.match(page, /Cronologia.*expired-row.*Scaduta/);
  assert.doesNotMatch(page, /Solo questa volta|Rifiuta/);
});

test("localizes a single hidden parameter and does not echo unexpected preview text", () => {
  const request = {
    id: "request",
    capabilityId: "cli.run-command",
    fingerprintPrefix: "1f78b2fd569e",
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
  };
  const page = render({
    configured: true,
    pending: [
      { ...request, description: "Run a server command · 1 parameter hidden" },
      { ...request, id: "other", description: "sensitive-private-preview" },
    ],
    history: [],
    permissions: [],
  });

  assert.match(page, /Esegui un comando sul server · 1 parametro nascosto/);
  assert.doesNotMatch(page, /sensitive-private-preview/);
});

test("the owner reads the whole command, what «Sempre» covers, and can take it back", async (t) => {
  const provider = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => provider.close());
  const center = new ApprovalCenter({ database: provider.scope(component.instanceId), ownerId: "owner" });
  const { approvalId } = await center.authorize({
    manifest: { id: "cli.run-command", name: "run_cli_command" },
    context: { userId: "owner" },
    input: { command: "bash", args: ["/x/job.sh", "a"] },
    subject: { preview: "bash /x/job.sh a", scope: { key: "job", label: "bash /x/job.sh con qualsiasi argomento" } },
  });
  const initial = await center.microfrontendData();
  const page = render(initial);

  assert.match(page, /bash \/x\/job\.sh a</);
  assert.match(page, /«Sempre» vale per .*bash \/x\/job\.sh con qualsiasi argomento/);
  assert.match(page, />Sempre</);
  assert.doesNotMatch(page, /Impronta|parametri nascosti|Permessi permanenti/);

  const allowed = render(await initial.actions.always(approvalId));
  assert.match(allowed, /Permessi permanenti.*con qualsiasi argomento.*Revoca/s);
});
