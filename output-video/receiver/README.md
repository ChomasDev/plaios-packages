# Schermo PLAIOS

Apri il ricevitore sul dispositivo che deve mostrare le risposte. Genera un codice in PLAIOS,
inserisci le otto cifre entro cinque minuti e scegli **Abbina**. Il codice vale una volta sola.

## iPhone e modalità telefono

In Safari apri **Condividi** e scegli **Aggiungi alla schermata Home**. Apri l’icona dalla Home
prima di abbinare lo schermo, così la credenziale viene salvata nel contesto in cui userai il
ricevitore. Nei browser che lo consentono puoi anche scegliere **Schermo intero**.

Lascia la pagina in primo piano e il telefono sbloccato. iOS può sospendere la pagina quando
cambi app o blocchi lo schermo. L’apertura automatica in background non è garantita.
Riapri l’icona per riprendere la ricezione. Il ricevitore scarta i contenuti già scaduti.

Con Ray-Ban Meta o Even G2 in modalità telefono, lo schermo di destinazione è l’iPhone.
La pagina non comunica direttamente con gli occhiali e non invia contenuti alle lenti.
Le funzioni native degli occhiali dipendono da un’integrazione separata.

**Chiudi** o il tasto **Esc** fuori dallo schermo intero eliminano la risposta corrente.
Per rimuovere l’abbinamento seleziona **Scollega** nella schermata di attesa. Se manca la
rete o se hai cancellato i dati del browser, revoca lo schermo anche in PLAIOS.

## Pubblicazione

Servi `index.html` su `/` e pubblica `receiver.css`, `receiver.js`, `manifest.webmanifest`,
`icon-192.png` e `icon-512.png` alla radice della stessa origine HTTPS dedicata alle API.
Questo documento rimane nel pacchetto. Il ricevitore non richiede una build né un service worker.

Il browser conserva in `localStorage` solo nome dello schermo, credenziale revocabile, ultimo
identificativo accettato e stato della conferma. Nessun testo, grafico o file multimediale viene
salvato dal ricevitore. Mantieni l’origine separata da altre app e script. Imposta
`Cache-Control: no-store` sulle risposte API e non registrare i dati di abbinamento.

Per un’immagine o un video, il server deve indicare l’origine HTTPS già autorizzata nell’header
`X-PLAIOS-Media-Origin` della risposta a `/api/frame`. La CSP del ricevitore deve ammettere tale
origine in `connect-src` e gli URL `blob:` in `img-src` e `media-src`. Il server dei file deve
consentire la lettura CORS dall’origine del ricevitore, senza credenziali né reindirizzamenti.

Il client scarica il file in memoria prima di mostrarlo e lo rilascia alla chiusura o scadenza.
Accetta immagini PNG, JPEG, WebP, AVIF o GIF fino a 16 MiB e video MP4, WebM o Ogg fino a
64 MiB. La riproduzione dipende dai formati supportati dal browser. La conferma segnala che il
ricevitore ha accettato il frame e non certifica il completamento della riproduzione.
