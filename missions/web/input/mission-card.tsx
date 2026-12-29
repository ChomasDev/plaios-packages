import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from "@plaios/microfrontend";
import type { Checkpoint, Control, MissionStatus, MissionView } from "../../src/contracts.js";

const labels: Record<MissionStatus, string> = {
  queued: "In coda",
  waiting: "In attesa",
  running: "In corso",
  retrying: "In attesa di riprovare",
  approval: "Da approvare",
  paused: "In pausa",
  verified: "Verificata",
  failed: "Non riuscita",
  uncertain: "Esito incerto",
  expired: "Scaduta",
  cancelled: "Annullata",
};

const dateFormat = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" });

function Time({ iso }: { iso: string }) {
  return <time dateTime={iso}>{dateFormat.format(new Date(iso))}</time>;
}

function explanation({ status, detail, eventReceivedAt, waitFor }: MissionView) {
  switch (status) {
    case "waiting":
      return waitFor && !eventReceivedAt
        ? "La missione aspetta l’evento indicato nei dettagli."
        : "La missione aspetta che le altre missioni richieste superino le verifiche.";
    case "paused": return "Quando riprendi, la missione prosegue dal primo passo da verificare.";
    case "retrying": return "Il risultato non è ancora confermato. La verifica verrà ripetuta.";
    case "uncertain": return "Controlla se l’operazione è già avvenuta prima di riprovare. Non verrà ripetuta automaticamente.";
    case "expired": return "Il tempo a disposizione è finito prima dell’ultima verifica.";
    case "cancelled": return "Le operazioni già eseguite restano valide. Controlla quelle che erano in corso.";
    case "failed":
      if (detail.startsWith("The operation was declined.")) return "La richiesta è stata rifiutata in Approvazioni.";
      if (detail.startsWith("A prerequisite mission")) return "Una delle missioni richieste non ha superato la verifica.";
      if (detail.startsWith("The operation is no longer available")) return "L’operazione o le sue autorizzazioni sono cambiate.";
      if (detail.includes("Attempt limit reached.")) return "Tentativi esauriti. Controlla l’ultimo risultato prima di riprovare.";
      return "Il passo indicato non ha superato la verifica. Controlla il risultato prima di riprovare.";
  }
}

function Step({ step, index, current, status }: {
  step: Checkpoint;
  index: number;
  current: boolean;
  status: MissionStatus;
}) {
  const state = step.verifiedAt ? "Verificato"
    : status === "uncertain" && step.attempts ? "Esito incerto"
    : ["failed", "uncertain", "cancelled", "expired"].includes(status) ? (step.attempts ? "Non verificato" : "Non eseguito")
    : !current ? "In attesa"
    : status === "approval" ? "Da approvare"
    : status === "running" ? "Verifica in corso"
    : status === "retrying" ? "Da riprovare"
    : "Da verificare";
  const observed = step.observed ?? (step.verifiedAt ? step.equals : undefined);

  return (
    <li className="flex items-start gap-3 py-4 first:pt-0 last:pb-0" aria-current={current ? "step" : undefined}>
      <span aria-hidden="true" className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${
        step.verifiedAt
          ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
          : current ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
      }`}>
        {step.verifiedAt ? "✓" : index + 1}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className={`text-xs font-medium ${step.verifiedAt ? "text-emerald-800 dark:text-emerald-300" : "text-muted-foreground"}`}>
          Passo {index + 1} · {state}
        </p>
        <p className="font-medium leading-5">{step.title}</p>
        {observed !== undefined && (
          <p className="text-sm">
            {step.verifiedAt ? "Risultato" : "Ultimo valore"} <strong>{JSON.stringify(observed)}</strong>
            {!step.verifiedAt && <> · Atteso <strong>{JSON.stringify(step.equals)}</strong></>}
          </p>
        )}
        <details className="text-xs leading-5 text-muted-foreground">
          <summary className="cursor-pointer">Dettagli della verifica</summary>
          <p>Operazione <code>{step.capabilityId}{step.action && `:${step.action}`}</code></p>
          <p>Condizione <code>{step.path} = {JSON.stringify(step.equals)}</code></p>
          {step.attempts > 0 && <p>Tentativi effettuati · {step.attempts}</p>}
          {step.verifiedAt && <p>Verificato il <Time iso={step.verifiedAt} /></p>}
        </details>
      </div>
    </li>
  );
}

interface CardProps {
  mission: MissionView;
  eventsEnabled: boolean;
  listening: boolean;
  busy?: boolean;
  onControl?: (action: Control) => void;
}

export function MissionCard({ mission, eventsEnabled, listening, busy, onControl }: CardProps) {
  const { id, goal, status, steps } = mission;
  const verified = steps.filter(({ verifiedAt }) => verifiedAt).length;
  const next = steps[verified];
  const approval = status === "approval";
  const paused = status === "paused";
  const detail = explanation(mission);
  const titleId = "mission-title-" + id;

  return (
    <Card id={`mission-${id}`} aria-labelledby={titleId} className="min-w-0">
      <CardHeader className="space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2" aria-live="polite" aria-atomic="true">
          <Badge
            variant={status === "verified" ? "success" : "outline"}
            className={approval ? "border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200" : undefined}
          >
            {labels[status]}
          </Badge>
          <span className="text-xs tabular-nums text-muted-foreground">Passi verificati · {verified} di {steps.length}</span>
        </div>
        <CardTitle id={titleId} className="text-base leading-snug">{goal}</CardTitle>
        <progress className="block h-1.5 w-full" aria-label="Passi verificati" value={verified} max={steps.length} />
      </CardHeader>
      <CardContent className="space-y-4 p-4 text-sm sm:p-5">
        {approval && next && (
          <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 leading-5">
            <p className="font-semibold">Il passo {verified + 1} richiede la tua approvazione</p>
            <p>
              In Main apri <strong>Approvazioni</strong>. Controlla la richiesta per{" "}
              <code className="text-xs">{next.capabilityId}</code> e scegli se approvarla o rifiutarla.
            </p>
            {mission.approvalId && <p className="text-xs">ID richiesta · <code>{mission.approvalId}</code></p>}
            {listening && (
              <p>{eventsEnabled
                ? "Se approvi, la missione riprende da questo passo."
                : "Dopo la decisione, torna qui e scegli «Ricontrolla richiesta»."}</p>
            )}
          </div>
        )}
        {detail && <p className="leading-5">{detail}</p>}
        {mission.detail.endsWith("Notification delivery could not be confirmed.") && (
          <p className="text-sm text-muted-foreground">Non è stato possibile confermare la consegna della notifica.</p>
        )}
        <ol className="divide-y" aria-label="Passi della missione">
          {steps.map((step, index) => (
            <Step key={index} step={step} index={index} current={index === verified && Boolean(onControl)} status={status} />
          ))}
        </ol>
        <div className="space-y-1 border-t pt-3 text-xs leading-5 text-muted-foreground">
          {mission.nextAttemptAt && status === "retrying" && (
            <p>Prossimo tentativo · <Time iso={mission.nextAttemptAt} /></p>
          )}
          {onControl && <p>Scadenza · <Time iso={mission.deadline} /></p>}
          <details>
            <summary className="cursor-pointer">Dettagli della missione</summary>
            <p>ID missione · <code>{id}</code></p>
            <p>Creata il <Time iso={mission.createdAt} /></p>
            {!onControl && <p>Scadenza · <Time iso={mission.deadline} /></p>}
            {mission.waitFor && (
              <>
                <p>{mission.eventReceivedAt ? "Evento ricevuto" : "Evento richiesto"} · <code>{mission.waitFor.type}</code></p>
                <p>Origine · <code>{mission.waitFor.source}</code></p>
                <p>ID di correlazione · <code>{mission.waitFor.correlationId}</code></p>
              </>
            )}
            {mission.dependsOn.length > 0 && <p>Missioni richieste · {mission.dependsOn.join(", ")}</p>}
            {approval && eventsEnabled && onControl && (
              <div className="mt-2 space-y-2">
                <p>Se hai già deciso e la missione è ancora in attesa, controlla di nuovo la richiesta.</p>
                <Button variant="outline" disabled={busy} onClick={() => onControl("resume")}>Ricontrolla richiesta</Button>
              </div>
            )}
          </details>
        </div>
        {onControl && (
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby={titleId}>
            {(!approval || !eventsEnabled) && (
              <Button variant="outline" disabled={busy} onClick={() => onControl(paused || approval ? "resume" : "pause")}>
                {approval ? "Ricontrolla richiesta" : paused ? "Riprendi" : "Metti in pausa"}
              </Button>
            )}
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                if (window.confirm("Vuoi annullare la missione? Le azioni già eseguite resteranno in vigore.")) {
                  onControl("cancel");
                }
              }}
            >
              Annulla missione
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
