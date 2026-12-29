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

test("the owner page renders live actions, a short fingerprint, expiry, retry guidance and history", async (t) => {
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
  assert.match(page, /Approva una volta/);
  assert.match(page, /Rifiuta/);
  assert.match(page, /Scade/);
  assert.match(page, /ripeti il comando con gli stessi parametri/i);
  assert.match(page, /Una missione può riprendere da sola/);
  assert.match(page, /Esegui un comando di shell · 2 parametri nascosti/);
  assert.doesNotMatch(page, /Run a shell command|parameters hidden/);
  assert.ok(page.includes(approvalId));
  assert.ok(page.includes(initial.pending[0].fingerprintPrefix));
  assert.doesNotMatch(page, /hidden-command/);

  await initial.actions.grant(approvalId);
  assert.match(render(await center.microfrontendData()), /Approvata una volta/);
  await center.authorize(call);
  const next = await center.authorize(call);
  await initial.actions.deny(next.approvalId);
  const history = render(await center.microfrontendData());
  assert.match(history, /Nessuna richiesta da approvare/);
  assert.match(history, /Rifiutata/);
  assert.match(history, /Utilizzata/);
  assert.match(history, /non conferma che l’azione sia riuscita/);
  assert.doesNotMatch(history, /Approva una volta|hidden-command/);
});

test("unconfigured and unavailable owner dashboards expose no decision controls", () => {
  for (const data of [undefined, { configured: false, pending: [], history: [] }]) {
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
  });

  assert.match(page, /Nessuna richiesta da approvare/);
  assert.match(page, /Cronologia.*expired-row.*Scaduta/);
  assert.doesNotMatch(page, /Approva una volta|Rifiuta/);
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
  });

  assert.match(page, /Esegui un comando sul server · 1 parametro nascosto/);
  assert.doesNotMatch(page, /sensitive-private-preview/);
});
