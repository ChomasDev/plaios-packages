"use client";

import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  MicrofrontendFrame,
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

  return (
    <MicrofrontendFrame
      component={component}
      title="Night Reflection"
      description="Confronta i ricordi e rivedi le richieste ricorrenti. Ogni proposta che accetti crea una nota separata e conserva gli originali."
    >
      {!snapshot?.configured || !schedule ? (
        <p role="status">
          {snapshot?.configured === false
            ? "Imposta AGENT_OS_USER_ID nell’host per rivedere i tuoi ricordi."
            : "Collega Night Reflection all’host per avviare una revisione."}
        </p>
      ) : (
        <div className="night-review" aria-busy={busy}>
          <div className="night-review-toolbar">
            <div aria-live="polite">
              <h2 className="text-xl font-medium">{snapshot.pending} {snapshot.pending === 1 ? "proposta" : "proposte"} da valutare</h2>
              <p className="text-sm text-muted-foreground">
                {lastRun
                  ? `${lastRun.scanned} ${lastRun.scanned === 1 ? "ricordo confrontato" : "ricordi confrontati"} · `
                    + (lastRun.trigger === "manual" ? "Revisione manuale" : "Revisione programmata")
                    + " · " + new Date(lastRun.at).toLocaleString("it-IT")
                  : "Non hai ancora avviato una revisione."}
              </p>
            </div>
            <div className="night-review-actions">
              <Button variant="outline" disabled={disabled} onClick={() => run((api) => api.refresh())}>
                Aggiorna
              </Button>
              <Button disabled={disabled} onClick={() => run((api) => api.run())}>
                {busy ? "Aggiornamento…" : "Avvia revisione"}
              </Button>
            </div>
          </div>
          {(error || lastError) && <p role="alert" className="text-destructive">{error || "Revisione non riuscita. Controlla il collegamento alla memoria e al database."}</p>}
          <Card>
            <CardHeader>
              <div className="night-review-toolbar">
                <CardTitle>Revisione giornaliera</CardTitle>
                <Badge variant={schedule.enabled ? "success" : "outline"}>
                  {schedule.enabled ? schedule.time + " UTC" : "Disattivata"}
                </Badge>
              </div>
              <CardDescription>
                La revisione automatica propone modifiche senza salvare note o eseguire comandi.
                {schedule.enabled && !snapshot.listening && " Riavvia il modulo di ingresso nell’host per riprendere le revisioni."}
              </CardDescription>
            </CardHeader>
            <CardContent className="night-review-actions">
              <Label htmlFor="night-review-time">Orario UTC</Label>
              <Input
                id="night-review-time"
                type="time"
                className="w-32"
                value={time}
                disabled={disabled}
                onChange={(event) => setTime(event.target.value)}
                required
              />
              <Button
                variant="outline"
                disabled={disabled || !time || (schedule.enabled && time === schedule.time)}
                onClick={() => run((api) => api.schedule(true, time))}
              >
                {schedule.enabled ? "Salva orario" : "Attiva revisione giornaliera"}
              </Button>
              {schedule.enabled && (
                <Button
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => run((api) => api.schedule(false, schedule.time))}
                >
                  Disattiva
                </Button>
              )}
            </CardContent>
          </Card>
          {snapshot.pending > snapshot.findings.length && (
            <p role="status">Alcune fonti sono cambiate o non sono più disponibili. Avvia una nuova revisione per aggiornare l’elenco.</p>
          )}
          {lastRun && !snapshot.pending && <p>Non ci sono proposte da valutare.</p>}
          {snapshot.findings.map((item) => (
            <Review key={item.id} finding={item} run={run} disabled={disabled} />
          ))}
          {snapshot.reviewed.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Cronologia delle revisioni ({snapshot.reviewed.length})</summary>
              <ul className="mt-3 space-y-2">
                {snapshot.reviewed.map((item) => (
                  <li key={item.id}>
                    {names[item.kind]} · {item.decision === "applied" ? "Nota salvata" : "Proposta scartata"} · {new Date(item.at).toLocaleString("it-IT")}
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

  return (
    <Card>
      <CardHeader>
        <div className="night-review-toolbar">
          <CardTitle>{names[finding.kind]}</CardTitle>
          <Badge variant="outline">{finding.evidence.length} {finding.evidence.length === 1 ? "fonte" : "fonti"}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <fieldset className="night-evidence">
          <legend className="mb-2 text-sm font-medium">
            {conflict ? "Quale informazione è ancora valida?" : "Ricordi di origine"}
          </legend>
          {finding.evidence.map(({ ref, date, text }) => (
            <div className="night-source" key={ref}>
              {conflict && (
                <input
                  id={ref}
                  type="radio"
                  name={finding.id}
                  checked={selected === ref}
                  disabled={disabled}
                  onChange={() => setSelected(ref)}
                />
              )}
              <div>
                {conflict ? <label htmlFor={ref}>{text}</label> : <p>{text}</p>}
                <time dateTime={date}>{new Date(date).toLocaleDateString("it-IT")} · {ref.slice(0, 8)}</time>
              </div>
            </div>
          ))}
        </fieldset>
        <div className="night-proposal" aria-live="polite">
          <h3 className="mb-1 font-medium">Testo della nota</h3>
          <p>{conflict && !choice
            ? "Scegli l’informazione valida. Tutti i ricordi di origine verranno conservati."
            : choice ? confirmedFact(choice.text) : finding.proposal}</p>
        </div>
        <div className="night-review-actions">
          <Button
            disabled={disabled || (conflict && !choice)}
            onClick={() => run((api) => conflict ? api.apply(finding.id, selected) : api.apply(finding.id))}
          >
            Salva come nota separata
          </Button>
          <Button variant="outline" disabled={disabled} onClick={() => run((api) => api.dismiss(finding.id))}>
            Scarta
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
