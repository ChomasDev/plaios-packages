import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MissionPage from "@plaios/missions/web/input";

const component = { kind: "input", id: "missions.input", instanceId: "input:missions", config: {} };
const time = "2026-03-10T12:15:00Z";
const mission = {
  id: "m-1",
  goal: "Review <report>",
  createdAt: time,
  updatedAt: time,
  deadline: time,
  dependsOn: [],
  status: "approval",
  detail: "Awaiting a decision in the approval panel.",
  approvalId: "grant-42",
  steps: [
    { title: "Check stock", capabilityId: "stock.read", verifiedAt: time, path: "count", equals: 0, observed: 0, attempts: 1 },
    { title: "Save report", capabilityId: "reports.create", path: "saved", equals: true, attempts: 0 },
  ],
};

function render(data = {}) {
  return renderToStaticMarkup(createElement(MissionPage, {
    component,
    data: {
      ownerConfigured: true,
      listening: true,
      eventsEnabled: true,
      outputChannel: "telegram",
      missions: [mission],
      operations: [{ capabilityId: "any.provider", action: "show", fields: ["items", "listName"], retrySafe: true }],
      ...data,
    },
  }));
}

test("explains the next decision in Italian without changing titles or inventing a delivery", () => {
  const page = render();
  assert.match(page, /Review &lt;report&gt;/);
  assert.match(page, /Passi verificati · 1 di 2/);
  assert.match(page, /Passo 1 · Verificato/);
  assert.match(page, /Check stock/);
  assert.match(page, /Risultato <strong>0<\/strong>/);
  assert.match(page, /Passo 2 · Da approvare/);
  assert.match(page, /aria-current="step"/);
  assert.match(page, /Approvazioni/);
  assert.match(page, /grant-42/);
  assert.match(page, /reports.create/);
  assert.match(page, /Se approvi, la missione riprende da questo passo/);
  assert.doesNotMatch(page, /Awaiting a decision|Running|telegram|>Approva<|>Rifiuta</);
});

test("distinguishes manual checks, stopped execution and no owner", () => {
  assert.match(render({ eventsEnabled: false }), /Dopo la decisione, torna qui/);
  const stopped = render({ listening: false });
  assert.match(stopped, /L’esecuzione in background è ferma/);
  assert.doesNotMatch(stopped, /Se approvi, la missione riprende/);
  const unowned = render({ ownerConfigured: false });
  assert.match(unowned, /Configura il proprietario/);
  assert.doesNotMatch(unowned, /Check stock|Review|grant-42|Crea missione/);
});

test("preserves protocol values when localizing form options and failed checks", () => {
  const failed = {
    ...mission,
    status: "failed",
    approvalId: undefined,
    detail: "The result did not match the verification criterion. Attempt limit reached. Notification delivery could not be confirmed.",
    steps: [{ ...mission.steps[1], attempts: 2, observed: false }],
  };
  const page = render({ missions: [failed] });
  assert.match(page, /Tentativi esauriti/);
  assert.match(page, /confermare la consegna della notifica/);
  assert.match(page, /Ultimo valore <strong>false<\/strong>/);
  assert.match(page, /value="any.provider:show"/);
  assert.match(page, /Nome della lista/);
  assert.match(page, /value="open.length"/);
  assert.match(page, /value="boolean">Vero o falso/);
  assert.doesNotMatch(page, /Attempt limit|Notification delivery|Annulla missione/);
});
