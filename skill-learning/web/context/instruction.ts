const instructions = new Map([
  [
    "Confirm that the current request calls for this workflow.",
    "Verifica che questa procedura sia adatta alla richiesta attuale.",
  ],
  [
    "Check each result before continuing. Report any incomplete step.",
    "Controlla ogni risultato prima di proseguire. Segnala i passaggi incompleti.",
  ],
  [
    "Verify the evidence and final result before reporting success.",
    "Verifica i riscontri e il risultato finale prima di confermare la riuscita.",
  ],
  [
    "Ask for confirmation before making changes or sharing results.",
    "Chiedi conferma prima di apportare modifiche o condividere i risultati.",
  ],
  [
    "Give a short summary of the outcome and any open questions.",
    "Riassumi brevemente il risultato e le eventuali questioni aperte.",
  ],
  [
    "Include the sources used to verify the result.",
    "Includi le fonti usate per verificare il risultato.",
  ],
  [
    "Confirm the requested order of operations before starting.",
    "Prima di iniziare, conferma l’ordine richiesto per le operazioni.",
  ],
  [
    "Clarify the expected result with the user before proceeding.",
    "Chiarisci con l’utente il risultato atteso prima di procedere.",
  ],
  ["Present the result in Italian.", "Presenta il risultato in italiano."],
  ["Present the result in English.", "Presenta il risultato in inglese."],
]);

export function instruction(text: string, steps: string[]): string {
  const sequence = steps.join(" → ");

  if (text === "Previous runs used " + sequence + ".") {
    return "Passaggi delle esecuzioni precedenti · " + sequence + ".";
  }

  return instructions.get(text) ?? text;
}
