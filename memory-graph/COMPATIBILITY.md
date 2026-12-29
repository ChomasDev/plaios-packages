# Compatibilità con Graph Memory 0.6.3

**Esito del confronto del 29 dicembre 2026.** La build locale conserva le quattro tabelle e il formato dei file della 0.6.3. Per aggiornare occorre abbinare host, core e pannello della stessa build. I client che usano le vecchie API delle immagini o chiamano `reinforce(ids)` richiedono modifiche.

Il confronto riguarda `package.json`, `agent-os.package.yaml`, JavaScript e dichiarazioni TypeScript in `dist/src` del pacchetto installato. Le verifiche locali usano dati sintetici e SQLite. Non sono stati letti configurazione, database o allegati di produzione. La presenza di percorsi personalizzati, record orfani e consumer esterni va verificata in staging.

## Dati persistenti

Le colonne, i tipi, le chiavi primarie e i valori predefiniti di `schema.js` coincidono. La chiave primaria di ogni tabella è `id`.

| Tabella | Altri campi conservati | Indici |
| --- | --- | --- |
| `nodes` | `type`, `label`, `data`, `entry`, `metadata`, `embedding`, `userId`, `sessionId`, `kind`, `weight`, `accessCount`, `createdAt`, `updatedAt`, `lastAccessedAt`, `weightUpdatedAt` | Restano `(type, userId)` e `(sessionId, createdAt)`. Si aggiungono `(userId, createdAt)` e `(userId, kind, createdAt)`. |
| `node_details` | `nodeId`, `type`, `data`, `updatedAt` | Univoco su `(nodeId, type)` |
| `edges` | `sourceId`, `targetId`, `type`, `weight`, `metadata`, `createdAt`, `updatedAt` | Uno su `sourceId`, uno su `targetId` |
| `node_images` | `nodeId`, `file`, `mimeType`, `bytes`, `caption`, `role`, `source`, `metadata`, `createdAt` | `(nodeId, role)` |

Il provider SQLite locale aggiunge gli indici mancanti all'inizializzazione. Non è prevista una riscrittura automatica di nodi, allegati o passaggi.

- Gli ID precedenti delle entità vengono riusati quando tipo, etichetta e identità coincidono. Per le nuove entità la chiave distingue gli utenti dalle sessioni anonime. I dettagli esistenti vengono cercati tramite `(nodeId, type)`. I nuovi ID dei dettagli usano una coppia JSON per evitare collisioni.
- I testi durevoli lunghi conservano l'originale e i passaggi `<id>#chunk-1`, `<id>#chunk-2` e così via. Restano `chunkOf`, `chunkIndex` a partire da zero, `chunkCount`, `title`, `people` e l'arco `part-of` verso l'originale. I messaggi `working` restano interi.
- Un nuovo salvataggio può cambiare i confini dei passaggi, anche su testo privo di punteggiatura. Se cambierebbe o eliminerebbe un passaggio con allegati, la scrittura si interrompe prima di modificare il documento. La cancellazione esplicita dell'originale include i passaggi riconosciuti e i rispettivi allegati.

## Host, manifest e ricerca

La 0.6.3 dichiara `@plaios/core` 0.2.1, `@plaios/microfrontend` 0.1.5 e Node ≥ 22.5. Il checkout usa le dipendenze del workspace. Conserva l'interfaccia `memory-graph.memory`, la dipendenza `database`, la capability `memory.graph.write` 1.0.0, il nome `memory_graph_write` e l'entry web. Aggiunge `web.canvas: scene`. Aggiornare anche il catalogo degli strumenti e gli eventuali schemi salvati nella cache.

Le opzioni del manifest conservano i valori predefiniti `accessBoost=0.1`, `halfLifeMs=2592000000`, `traversalDepth=2`, `chunkThresholdChars=1200` e `chunkTargetChars=700`. Restano disponibili gli stessi provider di embedding, estrazione e ricerca vettoriale. Il limite locale di ricerca è 5.000 candidati per impostazione predefinita.

| Operazione | Differenze da verificare |
| --- | --- |
| `recall({ userId, reinforce: false })` | Entrambe le versioni consentono la preselezione senza modificare peso e contatori. Il nuovo core dichiara il flag in `MemoryQuery`. |
| `reinforce(ids, userId)` | Prima bastavano gli ID. Ora serve un'identità verificata. Solo gli ID distinti e appartenenti all'utente ricevono il rinforzo. |
| `associate({ userId, sourceId, targetId, type, metadata })` | L'host può creare un collegamento verificando entrambi gli estremi nella sezione serializzata. I metodi privilegiati `link` e `upsertNode` restano interni all'uso fidato. |
| `MemoryIndex` | L'host dispone di `neighbors`, `reinforce` e `listNodes({ userId, type?, excludeType? })`. I filtri passano al database. La navigazione esclude relazioni tra identità incompatibili. |
| Ranking | Restano corrispondenze esatte, termini pesati e vettori. La ricerca locale evita il doppio conteggio dell'etichetta ricavata dal testo e riserva il budget alle memorie pertinenti. Ordine e punteggi possono variare. |
| Documenti | La nuova scrittura esegue un'estrazione sul documento e raggruppa gli embedding dei passaggi. Una ricerca testuale esclude il genitore suddiviso. `get(id)` conserva il testo completo. |

## Immagini e pannello privato

L'host fornisce `ownerId` e `cwd`. Senza un proprietario valido il pannello resta vuoto, senza query o azioni. La 0.6.3 carica la scena globale e accetta `userId` nel form. La nuova scena mostra e conteggia solo nodi e archi del proprietario, con entrambi gli estremi verificati. `actions.remember` accetta solo `{ content }`. Anche `forget` e `clear` del pannello applicano lo stesso vincolo.

I file restano sotto `<cwd>/.agent-os/data/memory-graph/images`, nella sottocartella del nodo prevista dalla 0.6.3. La colonna `file` contiene il percorso relativo. La cartella è fissa. Se la 0.6.3 usava `imageDirectory`, predisporre in staging una copia fisica che conservi tutti i percorsi relativi. I collegamenti simbolici e i file con più collegamenti fisici vengono rifiutati.

- L'ispettore carica le schede tramite `queries.images(nodeId)` e una singola anteprima tramite `queries.image(id)`. Il pannello generale evita il conteggio globale `imageCount`. La proprietà si verifica sul nodo e sugli eventuali identificativi presenti nei metadati della foto.
- `actions.addImage({ nodeId, dataUrl, role?, caption? })`, `actions.updateImage({ id, role?, caption? })` e `actions.removeImage(id)` restituiscono le schede aggiornate del nodo. Un vecchio frontend che si aspetta l'intera scena deve essere aggiornato. L'editing preserva i metadati privati preesistenti. Il browser riceve solo ID, ruolo, didascalia, MIME, dimensione e data.
- I file PNG, JPEG, GIF e WebP esistenti possono arrivare a 25 MiB. Il pannello accetta un nuovo file fino a 700 KiB come data URL raster, entro il limite di 1.000.000 caratteri del bridge. La didascalia arriva a 500 caratteri. Si conservano i ruoli della 0.6.3, inclusi `character_sheet` e `alt_form`. Le nuove righe aggiungono `ownerId` e `graphImageSha256` nei metadati. I file storici privi di impronta sono verificabili per percorso, formato e lunghezza.
- Il pannello rifiuta URL esterni, percorsi locali, riferimenti `upload:` e `attachment:`. Sono assenti il download tramite `fetch`, gli export pubblici delle immagini e i metodi `addNodeImage`, `nodeImages`, `readNodeImage`, `updateNodeImage` e `removeNodeImage`. Per i plugin che usavano questi metodi serve una migrazione ad `AssetLibrary` e un’autorizzazione esplicita nell’host.
- La 0.6.3 aggiunge riepiloghi a `metadata.graphImages` o `content.images` durante `get` e `recall`. La build locale mantiene questi riferimenti fuori dal flusso di memoria degli altri plugin. Anche `memory_graph_write` omette `nodes[].images`. Un tentativo diretto di inviare allegati con il vecchio comando restituisce `VALIDATION_ERROR` prima delle scritture. Nella 0.6.3 un errore `IMAGE_FAILED` poteva invece lasciare nodi e archi salvati.

## Raccolte private e dati precedenti

L’estensione facoltativa `AssetLibraryProvider` aggiunge `openAssets({ ownerId, namespace })`. L’host autorizza l’istanza del plugin e le passa una vista revocabile della sola raccolta. Il namespace deve rispettare `^[a-z][a-z0-9-]{0,62}$`. Sono riservati `user-memory`, `protocol`, `chat-history`, `night-reflection`, `host` e `plaios-chat`.

- Le entità esistenti conservano l’ID se `userId` e `metadata.namespace` corrispondono esattamente. Le normali `MemoryEntry` restano distinte. Le immagini storiche possono ereditare il namespace dal nodo. Identità anonime o in conflitto e namespace immagine diversi rendono i dati inaccessibili alla raccolta.
- I nuovi ID distinguono proprietario, namespace, tipo ed etichetta normalizzata. `save` unisce i campi al primo livello. Il chiamante può fornire un ID solo per aggiornare la stessa scheda, senza cambiare tipo o nome. Se più record storici hanno lo stesso nome e tipo, occorre indicare l’ID scelto da `list`.
- `link` collega schede della stessa raccolta. `linkNamed` richiede un’unica entità generica dello stesso proprietario tra i tipi indicati e restituisce un esito booleano. Il grafo continua a mostrare le schede al proprietario e a includerle nella ricerca. La memoria ordinaria non può riscriverle o cancellarle. I comandi espliciti del proprietario nel pannello possono farlo.
- Le immagini passano come `Uint8Array` fino a 25 MiB. Il limite di 700 KiB resta quello del pannello web. L’API verifica formato e dimensioni e conserva il percorso e l’impronta internamente. Ogni accesso ricontrolla la proprietà nella stessa coda delle scritture del grafo.
- I nuovi metadati applicativi delle immagini sono separati dai campi di sistema. Si accettano fino a 32 stringhe di 16.384 caratteri ciascuna. I nomi devono rispettare `^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`. Sono riservati i campi di identità, autorizzazione, credenziali, file e grafo. Nelle righe 0.6.3 i dati privati e applicativi erano mescolati. Per quelle sole righe sono visibili i campi riconosciuti `addedBy`, `jobId`, `form`, `provider`, `model`, `prompt` e `shotId`.

## Prova di aggiornamento in staging

1. Preparare una copia coerente e isolata di database, file delle immagini ed eventuale indice vettoriale. Conservare il namespace, i percorsi relativi e una copia intatta per il ripristino. Usare un solo processo per namespace e un host separato dalla produzione.
2. Verificare che ogni allegato punti a un nodo con proprietario identificabile e a un file regolare nella cartella prevista. Confrontare conteggi e impronte prima dell'avvio e dopo la prima apertura. Tenere separati i record orfani o incoerenti. L'app impedisce il riuso automatico di un ID con allegati orfani.
3. Avviare insieme core, host, pannello e grafo candidati. Controllare le quattro tabelle e i due indici aggiunti. Verificare con due identità di prova che la scena, i conteggi, le schede e le anteprime restino separati. Ripetere senza proprietario e controllare che il bridge sia vuoto.
4. Su dati sintetici, provare modifica della didascalia, aggiunta, riavvio e rimozione. Verificare anche la cancellazione del documento con passaggi, la protezione degli allegati dell'altro utente e il rifiuto di link simbolici o file incoerenti. Provare `recall` senza boost, poi il rinforzo esplicito, confrontando i contatori.
5. Confrontare le prime risposte delle ricerche campione e la completezza dei riferimenti. Bloccare il passaggio se un consumer richiede ancora le API immagini pubbliche, se manca un file o se compare un record di un altro utente.
6. In caso di errore arrestare la build candidata e ripristinare insieme versione precedente, database, immagini e indice dalla stessa copia. Le scritture sono serializzate nel processo. SQLite, filesystem e indice vettoriale non condividono una transazione e un arresto improvviso può richiedere un recupero dalla copia.

Dalla radice del workspace si possono ripetere le verifiche locali con dati sintetici.

```sh
pnpm --dir packages/memory-graph typecheck
pnpm --dir packages/memory-graph test
pnpm exec eslint packages/memory-graph --max-warnings=0
```
