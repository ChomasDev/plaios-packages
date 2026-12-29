"use client";

import {
  Button,
  CardTitle,
  ConfigurationEditor,
  Input,
  MicrofrontendFrame,
  Notice,
  Select,
  Switch,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState } from "react";

import type { DisplayDashboard, DisplaySnapshot, PairingCode } from "../../src/index.js";
import { cleanBinding, makeBinding, overlaps, profiles, routeLabel } from "./binding.js";

const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";
const noteStyle = "max-w-[65ch] text-sm leading-6 text-muted-foreground";

export default function Displays({ component, data, onSaveConfig }: MicrofrontendProps<DisplayDashboard>) {
  const [snapshot, setSnapshot] = useState<DisplaySnapshot | undefined>(data);
  const [pairing, setPairing] = useState<PairingCode>();
  const [profile, setProfile] = useState(0);
  const [draft, setDraft] = useState(() => makeBinding(0));
  const [revokeId, setRevokeId] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const actions = data?.actions;
  const screens = snapshot?.displays ?? [];
  const binding = cleanBinding(draft);
  const conflict = screens.find((other) => overlaps(other, binding));
  const pending = snapshot?.pairingExpiresAt;
  const ready = Boolean(snapshot?.running && actions);
  const showPairing = adding || !screens.length || Boolean(pending);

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

  async function refresh() {
    if (!actions) return;

    const next = await actions.refresh();
    setSnapshot(next);
    if (!next.pairingExpiresAt || pairing?.expiresAt !== next.pairingExpiresAt) setPairing(undefined);
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Schermi"
      description="L’agente risponde in chat o a voce e può mostrare una scheda sullo schermo che abbini."
      actions={actions && (
        <>
          <Button variant="ghost" disabled={busy} onClick={() => void run(refresh)}>Aggiorna</Button>
          {ready && screens.length > 0 && !pending && (
            <Button variant="outline" aria-expanded={adding} onClick={() => setAdding(!adding)}>
              {adding ? "Chiudi" : "Abbina uno schermo"}
            </Button>
          )}
        </>
      )}
    >
      <div className="max-w-4xl space-y-12 [overflow-wrap:anywhere]" aria-busy={busy}>
        {error && <Notice tone="error">{error}</Notice>}
        {snapshot && !snapshot.configured && (
          <Notice tone="warning">Imposta AGENT_OS_USER_ID nell’ambiente e riavvia PLAIOS per abilitare l’abbinamento.</Notice>
        )}
        {snapshot && !snapshot.running && (
          <Notice tone="warning">Ricevitore non disponibile. Controlla host e porta nelle impostazioni.</Notice>
        )}

        {ready && showPairing && (
          <section className="space-y-6">
            <CardTitle>{screens.length ? "Abbina uno schermo" : "Abbina il primo schermo"}</CardTitle>
            <div className="space-y-1">
              <p className="display-address text-[15px] leading-6">
                Apri sullo schermo{" "}
                <a
                  className="font-medium text-primary underline-offset-4 hover:underline"
                  href={snapshot!.receiverUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {snapshot!.receiverUrl}
                </a>
              </p>
              {snapshot!.receiverUrl.startsWith("http:") && (
                <p className={noteStyle}>Per TV e iPhone serve un indirizzo HTTPS che i dispositivi possano raggiungere.</p>
              )}
            </div>
            {pending ? (
              <div className="space-y-4">
                {pairing && pairing.expiresAt === pending ? (
                  <>
                    <output
                      className="block font-mono text-4xl leading-tight font-semibold tracking-[0.06em] select-all"
                      aria-label="Codice di abbinamento"
                    >
                      {pairing.code.slice(0, 4)} {pairing.code.slice(4)}
                    </output>
                    <p className="text-[15px] leading-6">
                      Scrivilo sullo schermo entro le {new Date(pending).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}.
                    </p>
                  </>
                ) : <p className="text-[15px] leading-6">C’è già un codice attivo. È visibile solo nella pagina che lo ha creato.</p>}
                <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
                  setSnapshot(await actions!.cancelCode());
                  setPairing(undefined);
                })}>Annulla codice</Button>
              </div>
            ) : (
              <form className="space-y-5" onSubmit={(event) => {
                event.preventDefault();
                if (conflict || !binding.name || !binding.channel) return;

                void run(async () => {
                  const issued = await actions!.issueCode(binding);
                  setPairing(issued);
                  setAdding(false);
                  setSnapshot((previous) => previous && { ...previous, pairingExpiresAt: issued.expiresAt });
                });
              }}>
                <div className="grid gap-5 sm:grid-cols-2">
                  <label className={fieldStyle}>Da dove parte la richiesta
                    <Select
                      className="display-choices"
                      disabled={busy}
                      value={profile}
                      onChange={(event) => {
                        const index = Number(event.target.value);
                        setProfile(index);
                        setDraft(makeBinding(index));
                      }}
                    >
                      {profiles.map(({ title }, index) => <option key={title} value={index}>{title}</option>)}
                    </Select>
                  </label>
                  <label className={fieldStyle}>Nome dello schermo
                    <Input required maxLength={96} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                  </label>
                </div>
                <label className="flex max-w-xl items-center justify-between gap-6 text-[15px] leading-6">
                  È una TV condivisa
                  <Switch checked={draft.shared} onChange={(shared) => setDraft({ ...draft, shared })} />
                </label>
                {draft.shared && (
                  <p className={noteStyle}>Mostra qualcosa solo se lo chiedi, per esempio «Mostrami il meteo sulla TV». Compila la stanza se l’ingresso la comunica.</p>
                )}
                {draft.channel === "voice-live" && (
                  <p className={noteStyle}>Scegli lo stesso profilo in Live Voice. Su iPhone tieni il ricevitore in primo piano.</p>
                )}
                {/* A custom route has nothing filled in, so its fields start open. */}
                <details
                  key={profile}
                  open={!profiles[profile]?.channel}
                  onInvalidCapture={(event) => { event.currentTarget.open = true; }}
                >
                  <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">Canale, dispositivo e stanza</summary>
                  <div className="grid gap-5 pt-4 sm:grid-cols-3">
                    <label className={fieldStyle}>Canale in ingresso
                      <Input maxLength={96} pattern={"[a-zA-Z0-9][a-zA-Z0-9._:\\-]*"} placeholder="desktop" value={draft.channel} onChange={(event) => setDraft({ ...draft, channel: event.target.value })} />
                    </label>
                    <label className={fieldStyle}>Dispositivo di origine
                      <Input maxLength={96} placeholder="Qualsiasi" value={draft.device ?? ""} onChange={(event) => setDraft({ ...draft, device: event.target.value })} />
                    </label>
                    <label className={fieldStyle}>Stanza
                      <Input maxLength={96} placeholder="Qualsiasi" value={draft.room ?? ""} onChange={(event) => setDraft({ ...draft, room: event.target.value })} />
                    </label>
                  </div>
                </details>
                {conflict && (
                  <Notice tone="warning">Questa regola si sovrappone a «{conflict.name}». Cambia l’origine oppure scollega quello schermo.</Notice>
                )}
                <Button type="submit" disabled={busy || Boolean(conflict) || !binding.name || !binding.channel}>
                  {busy ? "Attendi…" : "Crea codice monouso"}
                </Button>
              </form>
            )}
          </section>
        )}

        {ready && screens.length > 0 && (
          <section>
            <CardTitle>Schermi abbinati</CardTitle>
            <ul className="divide-y">
              {screens.map((screen) => (
                <li key={screen.id} className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 py-4">
                  <div className="min-w-0">
                    <p className="text-[15px] leading-6 font-semibold">{screen.name}</p>
                    <p className="text-sm leading-6 text-muted-foreground">
                      <span className={cn(screen.online && "font-medium text-success")}>{screen.online ? "Connesso" : "Non connesso"}</span>
                      {" · "}{screen.shared ? "TV condivisa" : "Personale"}
                      {" · "}<code className="font-mono text-[13px]">{routeLabel(screen)}</code>
                    </p>
                  </div>
                  {revokeId === screen.id ? (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run(async () => {
                        setSnapshot(await actions!.revoke(screen.id));
                        setRevokeId(undefined);
                      })}>Scollega, servirà un nuovo codice</Button>
                      <Button variant="ghost" size="sm" onClick={() => setRevokeId(undefined)}>Annulla</Button>
                    </div>
                  ) : (
                    <Button className="max-sm:-ml-3" variant="ghost" size="sm" disabled={busy} onClick={() => setRevokeId(screen.id)}>Scollega</Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
      </div>
    </MicrofrontendFrame>
  );
}
