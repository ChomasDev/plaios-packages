"use client";

import {
  Button,
  CardTitle,
  ConfigurationEditor,
  Empty,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  Switch,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState } from "react";

interface Prediction {
  id: string;
  key: string;
  description: string;
  actionPrompt: string;
  minuteOfDay: number;
  weekdays: number[];
  timezone: string;
  occurrences: number;
  status: "active" | "dismissed" | "promoted" | "muted";
  ignoredCount: number;
  lastAskedAt?: string;
}

interface PredictorData {
  listening: boolean;
  outputChannel: string;
  predictions: Prediction[];
  actions?: {
    refresh(): Promise<PredictorData>;
    analyze(): Promise<PredictorData>;
    ask(idOrKey: string): Promise<PredictorData>;
    dismiss(idOrKey: string): Promise<PredictorData>;
    resume(idOrKey: string): Promise<PredictorData>;
    remove(idOrKey: string): Promise<PredictorData>;
  };
}

const DAYS = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];

const dateFormat = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export default function PatternPredictorSurface({ component, data, onSaveConfig }: MicrofrontendProps<PredictorData>) {
  const [snapshot, setSnapshot] = useState(data);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const actions = snapshot?.actions;
  const predictions = snapshot?.predictions ?? [];

  useEffect(() => setSnapshot(data), [data]);

  async function run(label: string, operation: () => Promise<PredictorData>) {
    setBusy(label);
    setError(undefined);

    try {
      setSnapshot(await operation());
    } catch {
      setError("Operazione non riuscita. Aggiorna la pagina e riprova.");
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Abitudini"
      description={`Riconosce le richieste che ripeti alla stessa ora e te le propone qualche minuto prima${snapshot ? ` su ${snapshot.outputChannel}` : ""}.`}
      actions={actions && (
        <>
          <Button variant="ghost" disabled={Boolean(busy)} onClick={() => void run("refresh", actions.refresh)}>
            {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
          </Button>
          <Button variant="outline" disabled={Boolean(busy)} onClick={() => void run("analyze", actions.analyze)}>
            {busy === "analyze" ? "Ricerca…" : "Cerca abitudini ora"}
          </Button>
        </>
      )}
    >
      <div className="max-w-4xl space-y-12 [overflow-wrap:anywhere]" aria-busy={Boolean(busy)}>
        {error && <Notice tone="error">{error}</Notice>}
        {snapshot && !snapshot.listening && (
          <Notice tone="warning">Il modulo è fermo. Le proposte riprenderanno al riavvio.</Notice>
        )}
        {snapshot && (
          <section>
            <CardTitle>Le tue abitudini</CardTitle>
            {!predictions.length && (
              <Empty title="Ancora nessuna abitudine" className="pt-3">
                Ogni notte PLAIOS rilegge le chat. Una richiesta compare qui quando la ripeti in giorni diversi alla stessa ora.
              </Empty>
            )}
            <ul className="divide-y">
              {predictions.map((prediction) => (
                <Habit key={prediction.id} prediction={prediction} actions={actions} busy={busy} run={run} />
              ))}
            </ul>
          </section>
        )}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function Habit({ prediction, actions, busy, run }: {
  prediction: Prediction;
  actions: PredictorData["actions"];
  busy?: string;
  run(label: string, operation: () => Promise<PredictorData>): Promise<void>;
}) {
  const { id, description, status, occurrences, ignoredCount, lastAskedAt } = prediction;
  const active = status === "active";
  const details = [
    status === "muted" && "In pausa dopo troppe proposte senza risposta",
    status === "promoted" && "Già programmata",
    occurrences > 0 && `Vista in ${occurrences} ${occurrences === 1 ? "giorno" : "giorni"}`,
    lastAskedAt ? `Proposta il ${dateFormat.format(new Date(lastAskedAt))}` : "Mai proposta",
    active && ignoredCount > 0 && `${ignoredCount} senza risposta`,
  ].filter(Boolean);

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-10 gap-y-3 py-5">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-[15px] leading-6 font-semibold">{description}</p>
        <p className="text-[15px] leading-6">{schedule(prediction)}</p>
        <p className="text-sm leading-6 text-muted-foreground">{details.join(" · ")}</p>
      </div>
      {actions && (
        <div className="flex items-center gap-2">
          {active && (
            <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void run(id, () => actions.ask(id))}>
              {busy === id ? "Attendi…" : "Proponi ora"}
            </Button>
          )}
          <Button
            className="max-sm:first:-ml-3"
            size="sm"
            variant="ghost"
            disabled={Boolean(busy)}
            onClick={() => {
              if (window.confirm(`Eliminare «${description}»? PLAIOS potrà riproporla se continui a ripeterla.`)) {
                void run(id, () => actions.remove(id));
              }
            }}
          >
            Elimina
          </Button>
          <Switch
            className="ml-2"
            aria-label={`Proponi «${description}»`}
            checked={active}
            disabled={Boolean(busy)}
            onChange={(on) => void run(id, () => on ? actions.resume(id) : actions.dismiss(id))}
          />
        </div>
      )}
    </li>
  );
}

function schedule({ minuteOfDay, timezone, weekdays }: Prediction): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const time = `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`;
  const elsewhere = timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone;

  return `${days(weekdays)} alle ${time}${elsewhere ? ` (${timezone})` : ""}`;
}

function days(weekdays: readonly number[]): string {
  if (weekdays.length === 7) return "Ogni giorno";

  if (weekdays.join() === "1,2,3,4,5") return "Dal lunedì al venerdì";

  if (weekdays.join() === "0,6") return "Sabato e domenica";

  return "Ogni " + new Intl.ListFormat("it-IT").format(weekdays.map((day) => DAYS[day]!));
}
