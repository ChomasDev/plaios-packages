# @plaios/whatsapp

WhatsApp per PLAIOS riceve messaggi, risponde nella chat di origine e offre al proprietario lo strumento `send_whatsapp_message`. I tre ruoli condividono un dispositivo collegato tramite Baileys. Usa un **numero dedicato a PLAIOS** e conserva il numero personale per parlare con l’agente. Non serve un URL pubblico.

## Configurazione e collegamento

1. Imposta `AGENT_OS_USER_ID` nell’ambiente dell’host e `WHATSAPP_OWNER_NUMBER` con il numero personale completo di prefisso internazionale. Il numero identifica il mittente su WhatsApp, l’host stabilisce l’identità del proprietario in PLAIOS.
2. Attiva `whatsapp.input`, `whatsapp.output` e, se vuoi inviare messaggi ad altri contatti, `whatsapp.action`. Configura numero, ospiti, sessione e trascrizione sull’ingresso.
3. In Main apri WhatsApp. Dal telefono col numero dedicato, apri **Dispositivi collegati › Collega un dispositivo** e scansiona il QR. In alternativa, quando appare il QR, inserisci nel pannello il numero dedicato e scegli **Ottieni codice**. Completa il collegamento su quel telefono.
4. Scrivi dal numero personale al numero dedicato. Una risposta normale torna alla chat di origine. Da altri canali l’uscita generica scrive al numero del proprietario. Solo una richiesta autenticata del proprietario può usare `send_whatsapp_message` con `to` pari a `owner` o a un numero completo e `text` in chiaro.

Proteggi l’accesso amministrativo al pannello. QR, codici, anteprime e dati della sessione sono privati. Una richiesta duplicata per lo stesso numero condivide il codice in attesa. Il pannello scarta i risultati tardivi dopo arresto, collegamento o caduta della connessione. **Scollega** richiede la disconnessione dell’account. Per revocare l’accesso verifica anche l’elenco dei dispositivi collegati sul telefono.

Baileys usa WhatsApp Web. L’automazione di un account personale può comportare limitazioni o il blocco del numero.

## Migrazione dalla 0.1.2 alla 0.2.0

- Aggiorna prima l’host a una versione che supporti `required: [input]` per uscita e azione della stessa classe e inietti `ownerId`. Mantieni gli ID delle istanze esistenti. Se hai più ingressi WhatsApp imposta `inputInstance` per l’uscita e per l’azione, indicando l’ID esatto dell’ingresso desiderato. Con un ingresso puoi ometterlo.
- Riporta sull’ingresso gli eventuali valori definiti solo su uscita o azione. Non usare `ownerUserId` nel manifest o nel file di configurazione. Il costruttore standalone accetta ancora questo alias soltanto quando manca del tutto la proprietà `ownerId`. Senza un’identità host valida il proprietario non avvia turni privati e lo strumento non può inviare.
- Conserva `WHATSAPP_AUTH_DIRECTORY` e la directory di lavoro correnti. Il valore predefinito resta `.agent-os/whatsapp`, relativo alla directory da cui parte il processo. Se cambia la directory di lavoro, indica il percorso assoluto esistente. `session/` contiene credenziali e `contacted.json` i contatti autorizzati a rispondere. Proteggi entrambi e usa una cartella separata per ogni dispositivo. Evita che due processi usino la stessa sessione.
- Un normale arresto o riavvio conserva la sessione e attende la chiusura del trasporto. Alla conferma di disconnessione dell’account il driver cancella la sola sottocartella `session/`. I contatti autorizzati restano disponibili. Il riavvio invalida le precedenti operazioni del pannello. Ricaricalo se necessario. Un messaggio già trasmesso non può essere ritirato dall’arresto.
- Ricontrolla `WHATSAPP_GUEST_CAPABILITIES`. La 0.2.0 verifica ciascun ID con il catalogo opzionale `discovery`. Ammette solo ricerche pubbliche dichiarate idempotenti con permesso `web.search` ed eventualmente `network.http`. Esclude strumenti riservati al proprietario, con approvazione anche condizionale o con altri permessi come `attachments.read` e `display.present`. Se il catalogo manca l’elenco è vuoto.

## Ospiti e privacy

Con `WHATSAPP_GUESTS=off` risponde solo al proprietario. `allowlist` abilita come ospiti i numeri indicati in `WHATSAPP_GUEST_NUMBERS` e quelli già contattati tramite lo strumento. `everyone` abilita chiunque come ospite. Il limite predefinito è di 20 messaggi all’ora per chat. `WHATSAPP_NOTIFY_OWNER` inoltra al proprietario un’anteprima testuale anche quando le risposte agli ospiti sono disattivate. Impostalo a `false` per disabilitare l’inoltro.

Gli ospiti ricevono turni isolati con `guestInstructions`, senza gli strumenti privati, la memoria del proprietario o accesso alle azioni amministrative. Un identificatore WhatsApp nascosto senza numero verificabile non conferisce privilegi. Gruppi, aggiornamenti di stato, mittenti incoerenti e messaggi del dispositivo stesso sono ignorati. `/new` inizia una conversazione nuova. Le citazioni possono recuperare trascrizioni locali soltanto nella stessa conversazione e con lo stesso ruolo.

## Foto e vocali

- Foto, sticker e immagini JPEG, PNG, WebP o GIF vengono allegati al turno tramite un file temporaneo privato, eliminato alla fine. `maxImageBytes` vale 10 MiB per impostazione predefinita.
- Per trascrivere vocali, audio e video imposta `OPENAI_API_KEY` come segreto. Il file multimediale viene inviato all’API di trascrizione OpenAI anche per gli ospiti ammessi. `WHATSAPP_TRANSCRIPTION_MODEL` usa `gpt-4o-mini-transcribe` e `WHATSAPP_TRANSCRIPTION_LANGUAGE` usa `it` di default. `auto` rileva la lingua. I limiti predefiniti sono 25 MiB, 600 secondi di durata e 60 secondi di attesa. Senza chiave, un video con didascalia passa solo il testo.
- In caso di errore l’ospite riceve un messaggio generico. Gli allegati troppo grandi sono rifiutati anche quando la dimensione viene scoperta durante il download.

## Diagnosi del collegamento

Distingui l’avvio del componente dal collegamento del numero. Un ingresso può essere abilitato anche mentre WhatsApp è disconnesso. In Main il QR indica che puoi collegare il dispositivo. Solo lo stato `open` conferma l’abbinamento. QR e codici sono credenziali temporanee e non vanno copiati nei log o nei ticket.

Durante la migrazione, il trasporto incluso nella 0.2.0 ha restituito 405 prima del QR. La 0.2.1 usa Baileys 7.3.1 con la versione del protocollo fornita dalla libreria. Se il problema si ripete, verifica la versione effettivamente installata e lo stato della connessione. Prova il nuovo pacchetto in un profilo temporaneo senza credenziali e senza inviare messaggi. Conserva la cartella della sessione esistente e non collegare due processi allo stesso account.

## Verifica offline

Dal workspace esegui `pnpm --filter @plaios/whatsapp test`, `pnpm --filter @plaios/whatsapp typecheck` e `pnpm exec eslint packages/whatsapp`. Le prove usano trasporti simulati, cartelle temporanee, socket finti e trascrizioni simulate. Non richiedono un account.

## Esempio di istruzioni per gli ospiti

```
Rispondi per Go2Match, l'app delle serate con sfide fotografiche a sorpresa.
Con discoteche, event manager e PR: spiega cosa offre al locale (coinvolgere il pubblico
con le sfide, misurare ogni serata, promuovere gli eventi) e che non è biglietteria, liste
o tavoli. Per prezzi e iscrizione rimanda a https://go2match.app/locali.
Chiedi nome del locale e città e di' che verranno ricontattati. Su tutto il resto
prendi un messaggio.
```
