"use client";

import { useEffect, useState } from "react";
import {
  Button,
  CardTitle,
  Input,
  MicrofrontendFrame,
  Notice,
  Switch,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { confirmedFact, type Finding, type ReflectionData } from "../../src/contracts.js";

type Actions = NonNullable<ReflectionData["actions"]>;
type Operation = (actions: Actions) => Promise<ReflectionData>;

const names = {
  duplicate: "Possibili duplicati",
  contradiction: "Possibile contraddizione",
  consolidation: "Fatti collegati",
  procedure: "Procedura ricorrente",
};

const dateFormat = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const dayFormat = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium" });

/** The schedule is stored in UTC, so tell the reader when it falls on their clock. */
function localTime(utc: string) {
  return new Date(`${new Date().toISOString().slice(0, 10)}T${utc}Z`)
    .toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
}

export default function NightReflectionPage({ component, data }: MicrofrontendProps<ReflectionData>) {
  const [snapshot, setSnapshot] = useState(data);
  const [time, setTime] = useState(data?.schedule?.time ?? "03:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => setSnapshot(data), [data]);
  useEffect(() => setTime(snapshot?.schedule?.time ?? "03:00"), [snapshot?.schedule?.time]);

  async function run(operation: Operation) {
    if (!data?.actions || busy) return;

    setBusy(true);
    setError("");
    try {
      setSnapshot(await operation(data.actions));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "";

      if (message === "A different note already exists. The original was kept.") {
        setError("Esiste già una nota diversa. Ho conservato l’originale.");
      } else if (message === "The evidence changed. Run a fresh review.") {
        setError("I ricordi di origine sono cambiati. Avvia una nuova revisione.");
      } else {
        setError("Non ho potuto aggiornare la revisione. Aggiorna l’elenco e riprova.");
      }
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || !data?.actions;
  const { lastRun, lastError, schedule } = snapshot ?? {};

  const ready = Boolean(snapshot?.configured && schedule);

  return (
    <MicrofrontendFrame
      component={component}
      title="Night Reflection"
      description="Trova nei ricordi doppioni, contraddizioni e richieste ricorrenti. Quello che accetti diventa una nota nuova, gli originali restano."
      actions={ready && (
        <>
          <Button variant="ghost" disabled={disabled} onClick={() => run((api) => api.refresh())}>Aggiorna</Button>
          <Button variant="outline" disabled={disabled} onClick={() => run((api) => api.run())}>
            {busy ? "Attendi…" : "Avvia revisione"}
          </Button>
        </>
      )}
    >
      {!snapshot?.configured || !schedule ? (
        <Notice role="status">
          {snapshot?.configured === false
            ? "Imposta AGENT_OS_USER_ID nell’host per rivedere i tuoi ricordi."
            : "Collega Night Reflection all’host per avviare una revisione."}
        </Notice>
      ) : (
        <div className="max-w-4xl space-y-12 [overflow-wrap:anywhere]" aria-busy={busy}>
          {(error || lastError) && (
            <Notice tone="error">{error || "Revisione non riuscita. Controlla il collegamento alla memoria e al database."}</Notice>
          )}
          <section>
            <div aria-live="polite">
              <CardTitle>
                {snapshot.pending
                  ? `${snapshot.pending} ${snapshot.pending === 1 ? "proposta" : "proposte"} da valutare`
                  : "Nessuna proposta da valutare"}
              </CardTitle>
              <p className="text-sm leading-6 text-muted-foreground">
                {lastRun
                  ? `Ultima revisione ${lastRun.trigger === "manual" ? "avviata da te" : "programmata"}, `
                    + `${dateFormat.format(new Date(lastRun.at))}: ${lastRun.scanned} `
                    + (lastRun.scanned === 1 ? "ricordo confrontato." : "ricordi confrontati.")
                  : "Non hai ancora avviato una revisione."}
              </p>
            </div>
            {snapshot.pending > snapshot.findings.length && (
              <Notice role="status" className="mt-3">Alcune fonti sono cambiate. Avvia una nuova revisione per aggiornare l’elenco.</Notice>
            )}
            <div className="divide-y">
              {snapshot.findings.map((item) => (
                <Review key={item.id} finding={item} run={run} disabled={disabled} />
              ))}
            </div>
          </section>

          <section className="max-w-xl space-y-4">
            <div className="flex items-start justify-between gap-6">
              <div>
                <CardTitle id="night-schedule">Ogni notte</CardTitle>
                <p className="text-sm leading-6 text-muted-foreground">Prepara le proposte da solo. Non salva note e non esegue comandi.</p>
              </div>
              <Switch
                aria-labelledby="night-schedule"
                checked={schedule.enabled}
                disabled={disabled || !time}
                onChange={(enabled) => void run((api) => api.schedule(enabled, enabled ? time : schedule.time))}
              />
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1.5 text-sm font-medium">
                Orario UTC
                <Input
                  type="time"
                  className="w-36"
                  value={time}
                  disabled={disabled}
                  onChange={(event) => setTime(event.target.value)}
                  required
                />
              </label>
              {schedule.enabled && time && time !== schedule.time && (
                <Button size="lg" variant="outline" disabled={disabled} onClick={() => run((api) => api.schedule(true, time))}>
                  Salva orario
                </Button>
              )}
            </div>
            {time && <p className="text-sm leading-6 text-muted-foreground">Da te sono le {localTime(time)}.</p>}
            {schedule.enabled && !snapshot.listening && (
              <Notice tone="warning">Riavvia il modulo di ingresso nell’host per riprendere le revisioni.</Notice>
            )}
          </section>

          {snapshot.reviewed.length > 0 && (
            <details>
              <summary className="w-fit rounded-md text-sm font-medium text-muted-foreground hover:text-foreground">Proposte già valutate</summary>
              <ul className="mt-2 divide-y">
                {snapshot.reviewed.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-6 py-3 text-[15px] leading-6">
                    {names[item.kind]}
                    <span className="text-sm text-muted-foreground">
                      {item.decision === "applied" ? "Nota salvata" : "Proposta scartata"}, {dateFormat.format(new Date(item.at))}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </MicrofrontendFrame>
  );
}

function Review({ finding, run, disabled }: {
  finding: Finding;
  run(operation: Operation): Promise<void>;
  disabled: boolean;
}) {
  const [selected, setSelected] = useState<string>();
  const conflict = finding.kind === "contradiction";
  const choice = finding.evidence.find(({ ref }) => ref === selected);
  const note = choice ? confirmedFact(choice.text) : finding.proposal;

  return (
    <article className="space-y-5 py-7">
      <fieldset className="min-w-0">
        <legend className="text-[15px] leading-6 font-semibold">
          {names[finding.kind]}{conflict && ". Che cosa è ancora vero?"}
        </legend>
        {finding.evidence.map(({ ref, date, text }) => {
          const Row = conflict ? "label" : "div";

          return (
            <Row key={ref} className="mt-3 flex items-start gap-3 text-[15px] leading-6">
              {conflict && (
                <input
                  type="radio"
                  className="mt-1 size-4 shrink-0 accent-primary"
                  name={finding.id}
                  checked={selected === ref}
                  disabled={disabled}
                  onChange={() => setSelected(ref)}
                />
              )}
              <span className="min-w-0">
                {text}
                <time className="block text-sm text-muted-foreground" dateTime={date} title={ref}>{dayFormat.format(new Date(date))}</time>
              </span>
            </Row>
          );
        })}
      </fieldset>
      <p className="max-w-[65ch] text-[15px] leading-6 text-muted-foreground" aria-live="polite">
        {conflict && !choice ? "Scegli una riga per vedere la nota." : <>Nota: <span className="text-foreground">{note}</span></>}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={disabled || (conflict && !choice)}
          onClick={() => run((api) => conflict ? api.apply(finding.id, selected) : api.apply(finding.id))}
        >
          Salva la nota
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => run((api) => api.dismiss(finding.id))}>
          Scarta
        </Button>
      </div>
    </article>
  );
}
