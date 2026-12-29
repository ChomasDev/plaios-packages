"use client";

import {
  Button,
  CardTitle,
  ConfigurationEditor,
  Empty,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState } from "react";
import type { Dashboard, MissionPlan, MissionView } from "../../src/contracts.js";
import { Mission } from "./mission-card.js";
import { MissionForm } from "./mission-form.js";

function active(mission: MissionView) {
  return ["queued", "running", "paused", "approval", "retrying", "waiting"].includes(mission.status);
}

function messageFor(reason: unknown) {
  const message = reason instanceof Error ? reason.message : "";

  if (/deadline/i.test(message)) return "Scegli una scadenza futura entro 30 giorni.";
  if (/25 active/.test(message)) return "Hai già 25 missioni attive. Chiudine una per crearne un’altra.";
  if (/must finish/.test(message)) return "Attendi la fine dell’operazione o la decisione in Approvazioni.";
  if (/mission is closed/.test(message)) return "La missione si è già conclusa. Aggiorna i risultati.";
  if (/prerequisite|dependency|existing mission/i.test(message)) return "Scegli fino a otto missioni esistenti.";
  if (/credentials/.test(message)) return "Rimuovi credenziali, identità e comandi riservati dai parametri.";
  if (/dotted path/.test(message)) return "Indica il campo da controllare separando i livelli con un punto.";
  if (/inputJson|arguments|step input/i.test(message)) return "Controlla i parametri e i campi richiesti dall’operazione.";
  if (/allowedCalls|installed idempotent/.test(message)) return "L’operazione non è più disponibile. Aggiorna la pagina.";

  return "Non è stato possibile confermare l’esito. Aggiorna le missioni prima di riprovare.";
}

export default function MissionPage({
  component,
  data,
  onSaveConfig,
}: MicrofrontendProps<Dashboard>) {
  const [missions, setMissions] = useState(data?.missions ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [creating, setCreating] = useState(false);
  const live = missions.filter(active);
  const past = missions.filter((mission) => !active(mission));

  useEffect(() => setMissions(data?.missions ?? []), [data]);

  useEffect(() => {
    const refresh = data?.queries?.refresh;

    if (!data?.ownerConfigured || !refresh || !live.length || busy) return;

    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const items = await refresh();
        if (disposed) return;

        setMissions(items);
        setStale(false);
      } catch {
        if (!disposed) setStale(true);
      }

      if (!disposed) timer = setTimeout(poll, 5_000);
    };
    timer = setTimeout(poll, 5_000);

    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [data, live.length, busy]);

  async function refresh() {
    if (!data?.queries || busy) return;

    setBusy(true);
    try {
      setMissions(await data.queries.refresh());
      setError("");
      setStale(false);
    } catch {
      setStale(true);
    } finally {
      setBusy(false);
    }
  }

  async function change(operation: () => Promise<MissionView>) {
    if (busy) return false;

    setBusy(true);
    setError("");

    try {
      const updated = await operation();
      setMissions((items) => [updated, ...items.filter(({ id }) => id !== updated.id)]);

      return true;
    } catch (reason) {
      setError(messageFor(reason));

      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(plan: MissionPlan) {
    const created = await change(() => data!.actions!.create(plan));

    if (created) setCreating(false);

    return created;
  }

  const ready = Boolean(data?.ownerConfigured);

  return (
    <MicrofrontendFrame
      component={component}
      title="Mission Control"
      description="Segui un obiettivo passo dopo passo, anche quando chiudi la chat."
      actions={ready && (
        <>
          <Button variant="ghost" disabled={busy || !data?.queries} onClick={() => void refresh()}>Aggiorna</Button>
          <Button
            variant={creating ? "outline" : "default"}
            aria-expanded={creating}
            onClick={() => setCreating(!creating)}
          >
            {creating ? "Chiudi" : "Nuova missione"}
          </Button>
        </>
      )}
    >
      {error && <Notice tone="error">{error}</Notice>}
      {stale && <Notice tone="error">Dati non aggiornati. Riprova tra poco.</Notice>}
      {!data || !ready ? (
        <Empty title="Manca il proprietario">
          Configura il proprietario di PLAIOS per vedere le sue missioni.
        </Empty>
      ) : (
        <div className="space-y-10" aria-busy={busy}>
          {!data.listening && (
            <Notice tone="warning" role="status">
              L’esecuzione in background è ferma. Le missioni salvate restano disponibili.
            </Notice>
          )}
          {/* Hidden, not unmounted, so a half-written mission survives a look at the list. */}
          <section hidden={!creating} aria-label="Nuova missione" className="max-w-3xl">
            <CardTitle className="mb-5">Nuova missione</CardTitle>
            {data.operations.length ? (
              <MissionForm
                operations={data.operations}
                missions={missions}
                eventsEnabled={data.eventsEnabled}
                busy={busy || !data.actions}
                onCreate={create}
              />
            ) : (
              <Notice>
                Nessuna operazione disponibile. Controlla i plugin installati e le operazioni consentite nelle impostazioni.
              </Notice>
            )}
          </section>
          <section>
            <CardTitle>Attive</CardTitle>
            {!live.length && (
              <Empty title="Nessuna missione attiva" className="pt-3">
                Scegli «Nuova missione» e indica che cosa fare e quale risultato deve dare ogni passo.
              </Empty>
            )}
            <div className="divide-y">
              {live.map((mission) => (
                <Mission
                  key={mission.id}
                  mission={mission}
                  eventsEnabled={data.eventsEnabled}
                  listening={data.listening}
                  busy={busy || !data.actions}
                  onControl={(action) => void change(() => data.actions!.control(action, mission.id))}
                />
              ))}
            </div>
          </section>
          {past.length > 0 && (
            <section>
              <CardTitle>Concluse</CardTitle>
              <div className="divide-y">
                {past.map((mission) => (
                  <Mission key={mission.id} mission={mission} eventsEnabled={data.eventsEnabled} listening={data.listening} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
      <details>
        <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">
          Impostazioni avanzate e tentativi
        </summary>
        <div className="mt-6 max-w-4xl">
          <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        </div>
      </details>
    </MicrofrontendFrame>
  );
}
