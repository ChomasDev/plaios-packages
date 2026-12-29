const operations = new Map([
  ["Interpret a remote computer request", "Interpreta una richiesta per il computer remoto"],
  ["Run a server command", "Esegui un comando sul server"],
  ["Open a remote view", "Apri una vista remota"],
  ["Interpret a home automation request", "Interpreta una richiesta di domotica"],
  ["WhatsApp request", "Richiesta WhatsApp"],
  ["Tool call", "Usa uno strumento"],
  ["Run a shell command", "Esegui un comando di shell"],
  ["Run AppleScript", "Esegui uno script AppleScript"],
  ["List", "Mostra l’elenco"],
  ["Status", "Controlla lo stato"],
  ["Open app", "Apri un’app"],
  ["Open url", "Apri un indirizzo web"],
  ["Quit app", "Chiudi un’app"],
  ["Notify", "Invia una notifica"],
  ["Lock", "Blocca"],
  ["Sleep display", "Spegni lo schermo"],
  ["Wake display", "Riattiva lo schermo"],
  ["Set volume", "Imposta il volume"],
  ["Speak", "Leggi ad alta voce"],
  ["Screenshot", "Cattura lo schermo"],
  ["Open", "Apri"],
  ["Screen", "Visualizza lo schermo"],
  ["Click", "Fai clic"],
  ["Type", "Digita del testo"],
  ["List projects", "Elenca i progetti"],
  ["Open project", "Apri un progetto"],
  ["Launch agent", "Avvia un agente"],
  ["Send message", "Invia un messaggio"],
  ["Read thread", "Leggi una conversazione"],
  ["List threads", "Elenca le conversazioni"],
  ["Clone repo", "Clona un repository"],
  ["Call tool", "Usa uno strumento"],
  ["Get states", "Leggi gli stati"],
  ["Turn on", "Accendi"],
  ["Turn off", "Spegni"],
  ["Toggle", "Inverti lo stato"],
  ["Set brightness", "Imposta la luminosità"],
  ["Set color", "Imposta il colore"],
  ["Set temperature", "Imposta la temperatura"],
  ["Set hvac mode", "Imposta la modalità di climatizzazione"],
  ["Set position", "Imposta la posizione"],
  ["Volume up", "Alza il volume"],
  ["Volume down", "Abbassa il volume"],
  ["Mute", "Disattiva l’audio"],
  ["Unmute", "Riattiva l’audio"],
  ["Media play", "Avvia la riproduzione"],
  ["Media pause", "Metti in pausa la riproduzione"],
  ["Media stop", "Interrompi la riproduzione"],
  ["Close", "Chiudi"],
  ["Stop", "Arresta"],
  ["Unlock", "Sblocca"],
  ["Activate", "Attiva"],
]);

// Only display recognized operation names and counts from the redacted preview.
export function preview(description: string): string {
  const match = /^(.+) · (\d+) parameters? hidden$/.exec(description);
  const label = operations.get(match?.[1] ?? description) ?? "Azione protetta";
  const count = match?.[2];

  if (!count) return label;

  return label + " · " + (count === "1" ? "1 parametro nascosto" : count + " parametri nascosti");
}
