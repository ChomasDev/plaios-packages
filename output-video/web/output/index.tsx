"use client";

import {
  Button,
  ConfigurationEditor,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState } from "react";

import type { DisplayDashboard, DisplaySnapshot, PairingCode } from "../../src/index.js";
import { cleanBinding, makeBinding, overlaps, profiles, routeLabel } from "./binding.js";

export default function Displays({ component, data, onSaveConfig }: MicrofrontendProps<DisplayDashboard>) {
  const [snapshot, setSnapshot] = useState<DisplaySnapshot | undefined>(data);
  const [pairing, setPairing] = useState<PairingCode>();
  const [profile, setProfile] = useState(0);
  const [draft, setDraft] = useState(() => makeBinding(0));
  const [revokeId, setRevokeId] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const actions = data?.actions;
  const screens = snapshot?.displays ?? [];
  const binding = cleanBinding(draft);
  const conflict = screens.find((other) => overlaps(other, binding));
  const pending = snapshot?.pairingExpiresAt;

  useEffect(() => setSnapshot(data), [data]);

  useEffect(() => {
    if (!pending || !actions || busy) return;

    let disposed = false;
    const timer = setTimeout(async () => {
      try {
        const next = await actions.refresh();
        if (disposed) return;

        setSnapshot(next);
        if (!next.pairingExpiresAt || next.pairingExpiresAt !== pairing?.expiresAt) setPairing(undefined);
      } catch {
        if (!disposed) setError("Non riesco ad aggiornare lo stato. Riprova con Aggiorna.");
      }
    }, 4_000);

    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [actions, busy, pending, pairing, snapshot]);

  async function run(task: () => Promise<void>) {
    if (busy) return;

    setBusy(true);
    setError("");

    try {
      await task();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Operazione non riuscita.");
    } finally {
      setBusy(false);
    }
  }

  return <MicrofrontendFrame
    component={component}
    title="Schermi"
    description="La risposta resta in chat o a voce. L’agente può affiancarle una scheda sullo schermo abbinato."
  >
    <div className="display-manager">
      <header>
        <p>{snapshot?.running ? "Ricevitore attivo" : "In attesa del ricevitore"}</p>
        {actions ? <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
          const next = await actions.refresh();
          setSnapshot(next);
          if (!next.pairingExpiresAt || pairing?.expiresAt !== next.pairingExpiresAt) setPairing(undefined);
        })}>Aggiorna</Button> : null}
      </header>

      {error ? <p className="display-warning" role="alert">{error}</p> : null}
      {snapshot && !snapshot.configured ? <p className="display-warning">Imposta AGENT_OS_USER_ID nell’ambiente e riavvia PLAIOS per abilitare l’abbinamento.</p> : null}
      {snapshot && !snapshot.running ? <p className="display-warning">Ricevitore non disponibile. Controlla host e porta nella configurazione.</p> : null}
      {snapshot?.running && actions ? <>
        <section>
          <h2>Schermi abbinati <span>{screens.length}</span></h2>
          {screens.length === 0 ? <p>Non hai ancora autorizzato uno schermo. Crea un codice qui sotto per collegarne uno.</p> : null}
          {screens.map((screen) => <div key={screen.id} className="display-row">
            <div>
              <strong>{screen.name}</strong>
              <p>{screen.online ? "Connesso" : "Non connesso"} · {screen.shared ? "TV condivisa" : "Personale"}</p>
              <code>{routeLabel(screen)}</code>
            </div>
            {revokeId === screen.id ? <div className="display-actions">
              <Button variant="outline" onClick={() => setRevokeId(undefined)}>Annulla</Button>
              <Button disabled={busy} onClick={() => void run(async () => {
                setSnapshot(await actions.revoke(screen.id));
                setRevokeId(undefined);
              })}>Conferma revoca</Button>
            </div> : <Button variant="outline" disabled={busy} onClick={() => setRevokeId(screen.id)}>Revoca</Button>}
          </div>)}
        </section>

        <section>
          <h2>Abbina uno schermo</h2>
          {!pending ? <form onSubmit={(event) => {
            event.preventDefault();
            if (conflict || !binding.name || !binding.channel) return;

            void run(async () => {
              const issued = await actions.issueCode(binding);
              setPairing(issued);
              setSnapshot((previous) => previous && { ...previous, pairingExpiresAt: issued.expiresAt });
            });
          }}>
            <div className="display-choices" role="group" aria-label="Origine della richiesta">
              {profiles.map(({ title }, index) => <button
                type="button"
                key={title}
                disabled={busy}
                aria-pressed={profile === index}
                onClick={() => { setProfile(index); setDraft(makeBinding(index)); }}
              >{title}</button>)}
            </div>
            <div className="display-fields">
              <label>Nome dello schermo
                <input required maxLength={96} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </label>
              <label>Canale in ingresso
                <input required maxLength={96} pattern={"[a-zA-Z0-9][a-zA-Z0-9._:\\-]*"} placeholder="desktop" value={draft.channel} onChange={(e) => setDraft({ ...draft, channel: e.target.value })} />
              </label>
              <label>Dispositivo di origine
                <input maxLength={96} placeholder="Qualsiasi" value={draft.device ?? ""} onChange={(e) => setDraft({ ...draft, device: e.target.value })} />
              </label>
              <label>Stanza
                <input maxLength={96} placeholder="Qualsiasi" value={draft.room ?? ""} onChange={(e) => setDraft({ ...draft, room: e.target.value })} />
              </label>
            </div>
            <label className="display-check"><input type="checkbox" checked={draft.shared} onChange={(e) => setDraft({ ...draft, shared: e.target.checked })} /> TV condivisa</label>
            {draft.shared ? <p>Solo richieste esplicite come «Mostrami il meteo sulla TV». Compila la stanza se l’ingresso la comunica.</p> : null}
            {draft.channel === "voice-live" ? <p>Seleziona lo stesso profilo in Live Voice. Su iPhone tieni il ricevitore in primo piano per vedere le schede.</p> : null}
            {conflict ? <p className="display-warning" role="alert">Questa regola si sovrappone a «{conflict.name}». Specifica un’altra origine o revoca l’abbinamento esistente.</p> : null}
            <Button type="submit" disabled={busy || Boolean(conflict) || !binding.name || !binding.channel}>Crea codice monouso</Button>
          </form> : <div className="display-pair">
            {pairing && pairing.expiresAt === pending ? <>
              <output aria-label="Codice di abbinamento">{pairing.code.slice(0, 4)} {pairing.code.slice(4)}</output>
              <p>Inserisci il codice sul ricevitore entro le {new Date(pending).toLocaleTimeString("it-IT")}.</p>
            </> : <p>C’è già un codice attivo. È visibile solo nella pagina che lo ha generato.</p>}
            <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
              setSnapshot(await actions.cancelCode());
              setPairing(undefined);
            })}>Annulla codice</Button>
          </div>}
          <div className="display-address">
            <p>Indirizzo del ricevitore</p>
            <a href={snapshot.receiverUrl} target="_blank" rel="noopener noreferrer">{snapshot.receiverUrl}</a>
            {snapshot.receiverUrl.startsWith("http:") ? <p>Per TV e iPhone configura un indirizzo HTTPS raggiungibile dai dispositivi.</p> : null}
          </div>
        </section>
      </> : null}

      <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
    </div>
  </MicrofrontendFrame>;
}
