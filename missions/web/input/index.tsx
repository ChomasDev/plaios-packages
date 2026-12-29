"use client";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState } from "react";
import type { Dashboard, MissionView } from "../../src/contracts.js";
import { MissionCard } from "./mission-card.js";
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

  return (
    <MicrofrontendFrame
      component={component}
      title="Mission Control"
      description="Segui le missioni anche quando chiudi la chat. Ogni passo parte dopo la verifica del precedente."
    >
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {stale && <p role="alert" className="text-sm text-destructive">Dati non aggiornati. Riprova tra poco.</p>}
      {!data?.ownerConfigured ? (
        <p role="status" className="text-sm text-muted-foreground">
          Configura il proprietario di PLAIOS per vedere le sue missioni.
        </p>
      ) : (
        <div className="mission-control" aria-busy={busy}>
          {!data.listening && (
            <p className="mb-4 rounded-lg bg-muted p-3 text-sm" role="status">
              L’esecuzione in background è ferma. Le missioni salvate restano disponibili.
            </p>
          )}
          <div className="mission-columns">
            <section aria-label="Missioni" className="min-w-0 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="flex items-center gap-2 text-lg font-semibold">
                  Missioni attive <Badge variant="secondary">{live.length}</Badge>
                </h2>
                <Button variant="outline" disabled={busy || !data.queries} onClick={() => void refresh()}>
                  Aggiorna
                </Button>
              </div>
              {!live.length && (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  Nessuna missione attiva. Crea una missione per seguire un obiettivo passo dopo passo.
                </p>
              )}
              {live.map((mission) => (
                <MissionCard
                  key={mission.id}
                  mission={mission}
                  eventsEnabled={data.eventsEnabled}
                  listening={data.listening}
                  busy={busy || !data.actions}
                  onControl={(action) => void change(() => data.actions!.control(action, mission.id))}
                />
              ))}
              {past.length > 0 && <h2 className="pt-4 text-lg font-semibold">Risultati recenti</h2>}
              {past.map((mission) => (
                <MissionCard key={mission.id} mission={mission} eventsEnabled={data.eventsEnabled} listening={data.listening} />
              ))}
            </section>
            <Card className="min-w-0">
              <CardHeader className="p-4 sm:p-5">
                <CardTitle>Nuova missione</CardTitle>
                <CardDescription>Scegli cosa fare e quale risultato deve ottenere ogni passo.</CardDescription>
              </CardHeader>
              <CardContent className="p-4 sm:p-5">
                {data.operations.length ? (
                  <MissionForm
                    operations={data.operations}
                    missions={missions}
                    eventsEnabled={data.eventsEnabled}
                    busy={busy || !data.actions}
                    onCreate={(plan) => change(() => data.actions!.create(plan))}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Nessuna operazione disponibile. Controlla i plugin installati e le operazioni consentite nelle impostazioni.
                  </p>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
      <details className="space-y-4">
        <summary className="cursor-pointer text-sm font-medium">Impostazioni avanzate e tentativi</summary>
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
      </details>
    </MicrofrontendFrame>
  );
}
