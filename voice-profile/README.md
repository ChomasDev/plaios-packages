# @plaios/voice-profile

Libreria condivisa da Voice Live ed Echo. Esporta il profilo italiano, il formato delle voci e il filtro per campioni mono. Non è un plugin e non va aggiunta ai componenti di plaios.yaml.

- `@plaios/voice-profile/profile` espone `LIVE_RATE`, `LIVE_MODEL`, `MORBIDA`, `outputVoice` e le istruzioni vocali.
- `@plaios/voice-profile/effect` espone `createVoiceEffect(rate)`. Crea un filtro per flusso. Riutilizzalo per tutti i pacchetti di quel flusso e scartalo alla disconnessione.

La libreria non apre connessioni e non gestisce identità, credenziali, notifiche o dispositivi. I due canali ricevono i servizi dell’host attraverso le interfacce dichiarate nei rispettivi manifest.

Esegui `pnpm --filter @plaios/voice-profile test` nella radice del workspace.
