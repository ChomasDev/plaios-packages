import assert from "node:assert/strict";
import test from "node:test";

import { SQLiteDatabaseProvider } from "@plaios/sqlite";
import { ProjectBrain } from "../dist/src/index.js";
import { words } from "../dist/src/topics.js";

// First answers have the topic name in the question. Follow-ups resolve a choice without
// repeating the topic. No project names or keyword triggers are registered for this fixture.
const examples = [
  ["Dove spediamo il telescopio?", "Magazzino di Padova", "E per il corriere?", "Velox", "telescopio"],
  ["Carta per il catalogo?", "Cotone opaco", "Sì, quale grammatura?", "270 grammi", "catalogo"],
  ["Where should we host the webhook?", "Dublin cluster", "And its backup?", "Helsinki", "webhook"],
  ["Chi segue la serra?", "Marco Bianchi", "E come irrighiamo?", "Microgoccia", "serra"],
  ["What paints go on the bicycle?", "Ocean blue", "And the frame size?", "54 cm", "bicycle"],
  ["Prenotazione traghetto", "Partenza da Bari", "E il molo?", "Pontile dodici", "traghetto"],
  ["Controllo lampade", "Scena tramonto", "Anche il timer?", "23 minuti", "lampade"],
  ["Venue for the recital", "Cedar auditorium", "And the seats?", "Balcony seven", "recital"],
  ["Configurazione rilegatura", "Dorso rigido", "E le pagine?", "Centosessanta", "rilegatura"],
  ["Vinyl storage location", "Hall cabinet", "And how many?", "Thirty three", "vinyl"],
  ["Chi stampa le etichette?", "Fabbrica Nord", "E il formato?", "Quadrato piccolo", "etichette"],
  ["Lunch for the workshop", "Vegetable curry", "And dessert?", "Lemon tart", "workshop"],
];

const budget = 300;

function baseline(history, query, sortBySimilarity) {
  const keys = new Set(words(query));
  const ranked = history.toReversed().map(({ question, answer }) => {
    const tokens = new Set(words(question + " " + answer));
    const overlap = [...keys].filter((word) => tokens.has(word)).length;

    return {
      score: overlap / Math.sqrt(keys.size * tokens.size),
      text: "Earlier conversation  User — " + question + "\nAssistant — " + answer,
    };
  });

  if (sortBySimilarity) ranked.sort((left, right) => right.score - left.score);

  let selected = "";
  for (const { text } of ranked) {
    if (selected.length + text.length + 1 <= budget) selected += text + "\n";
  }

  return selected;
}

test("synthetic recall beats recent-only and independent lexical turns at the same budget", async (t) => {
  const db = new SQLiteDatabaseProvider({ databasePath: ":memory:" });
  t.after(() => db.close());

  const brain = new ProjectBrain({ database: db.scope("eval"), contextBudget: budget });
  const history = [];
  const user = { channel: "web", userId: "test", createdAt: new Date() };

  for (const [question, answer, followUp, result] of examples) {
    const sessionId = "session-" + history.length;

    for (const [text, output] of [[question, answer], [followUp, result]]) {
      const id = "turn-" + history.length;
      await brain.recordTurn({ ...user, sessionId, text, id }, output);
      history.push({ question: text, answer: output });
    }
  }

  const hits = { recent: 0, lexical: 0, branch: 0 };
  for (const [, direct, , adjacent, topic] of examples) {
    const fragments = await brain.contextFor({ ...user, sessionId: "fresh", text: topic, id: topic });
    const output = fragments.map(({ label, text }) => label + "  " + text).join("");
    assert.ok(output.length <= budget);

    for (const target of [direct, adjacent]) {
      hits.recent += Number(baseline(history, topic, false).includes(target));
      hits.lexical += Number(baseline(history, topic, true).includes(target));
      hits.branch += Number(output.includes(target));
    }
  }

  t.diagnostic("Targets recovered out of " + examples.length * 2 + " " + JSON.stringify(hits));
  assert.ok(hits.branch > hits.lexical && hits.branch > hits.recent);
  assert.ok(hits.branch >= 22);

  for (const text of ["penguin", "aeroplano", "panetteria"]) {
    assert.deepEqual(await brain.contextFor({ ...user, sessionId: "fresh", id: text, text }), []);
  }
});
