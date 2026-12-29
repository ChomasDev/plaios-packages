import assert from "node:assert/strict";
import test from "node:test";
import { instruction } from "../dist/web/context/instruction.js";
import { fixture, repeat } from "./fixtures.mjs";

test("the Italian review shows the actual steps and leaves the stored procedure intact", async (t) => {
  const { plugin } = await fixture(t);
  const { skills: [skill] } = await repeat(plugin);
  const { instructions } = skill.revisions[0];
  const text = instructions.map((step) => instruction(step, skill.steps));

  assert.deepEqual(text, [
    "Verifica che questa procedura sia adatta alla richiesta attuale.",
    "Passaggi delle esecuzioni precedenti · reports.collect → reports.summarize.",
    "Controlla ogni risultato prima di proseguire. Segnala i passaggi incompleti.",
  ]);
  assert.match(instructions[1], /^Previous runs used /);
});

test("only known system instructions are translated, including requests to answer in English", () => {
  const steps = ["note.write", "note.share"];
  const other = "Previous runs used custom.first → custom.last.";

  assert.equal(instruction(other, steps), other);
  assert.equal(instruction("Keep user text <unchanged>", steps), "Keep user text <unchanged>");
  assert.equal(instruction("Present the result in English.", steps), "Presenta il risultato in inglese.");
  assert.equal(instruction("Present the result in Italian.", steps), "Presenta il risultato in italiano.");
});
