"use client";

import { Button, Input, MicrofrontendFrame, type MicrofrontendProps } from "@plaios/microfrontend";
import { useEffect, useState, type FormEvent } from "react";
import type { GuardianData, RepositoryWatch, WorkflowRun } from "../../src/index.js";
import { maxMinutes, maxWatches, minMinutes } from "../../src/manifest.js";
import { reviewDraft, runUrl } from "../../src/review.js";

type Snapshot = Omit<GuardianData, "actions">;

const results = {
  success: "riuscito",
  failure: "non riuscito",
  timed_out: "tempo scaduto",
  startup_failure: "avvio non riuscito",
  action_required: "intervento richiesto",
};

function checkError(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : reason;

  switch (message) {
    case "Enter a repository as owner/name.": return "Inserisci il repository nel formato proprietario/nome.";
    case "Use a workflow filename such as ci.yml or a numeric ID.": return "Usa il nome del file, ad esempio ci.yml, o l’ID numerico del workflow.";
    case "Enter a branch such as main or feature/login.": return "Inserisci un ramo, ad esempio main o feature/login.";
    case "Verify the repository, workflow and GitHub Actions read access.":
      return "Verifica il repository, il workflow e i permessi di lettura su GitHub Actions.";
    case "GitHub requested a pause before the next check.": return "GitHub ha richiesto una pausa prima del prossimo controllo.";
    case "This repository and filter are already being watched.": return "Stai già seguendo questo repository con gli stessi filtri.";
    case "Choose 0 for manual checks or an interval of 5–10080 minutes.":
      return "Scegli 0 per i controlli manuali o un intervallo da 5 a 10080 minuti.";
    case "Alerts require a periodic check.": return "Per ricevere notifiche, programma un controllo periodico.";
    case "GitHub did not respond within 10 seconds.": return "GitHub non ha risposto entro 10 secondi.";
    case "GitHub returned an unreadable Actions response.": return "La risposta di GitHub Actions è illeggibile.";
    default: return "Operazione non riuscita. Controlla la connessione e le impostazioni di GitHub Guardian.";
  }
}

function time(at: number) {
  return <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString("it-IT")}</time>;
}

function Run({ repository, run }: { repository: string; run: WorkflowRun }) {
  const failed = run.conclusion !== "success";

  return (
    <li className="gg-run">
      <span aria-hidden="true" className={failed ? "gg-failure" : "gg-success"}>{failed ? "×" : "✓"}</span>
      <div>
        <a href={runUrl(repository, run.id)} rel="noopener noreferrer" target="_blank">
          <bdi>{run.name}</bdi> <span>#{run.id}</span>
        </a>
        <p><code><bdi>{run.branch || "Nessun ramo"}</bdi></code> · {results[run.conclusion]} · tentativo {run.attempt}</p>
        {failed && (
          <details className="gg-draft">
            <summary>Bozza di revisione per T3 Code</summary>
            <p>Seleziona la bozza per copiarla. Non viene inviato nulla a T3 Code.</p>
            <textarea
              aria-label={`Bozza di revisione per T3 Code, esecuzione ${run.id}`}
              rows={5}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
              value={reviewDraft(repository, run.id)}
            />
          </details>
        )}
      </div>
    </li>
  );
}

function RunList({ watch }: { watch: RepositoryWatch }) {
  const failed = watch.runs.filter((run) => run.conclusion !== "success");
  const passing = watch.runs.filter((run) => run.conclusion === "success");

  return (
    <>
      {watch.lastError && <p className="gg-error">{checkError(watch.lastError)}</p>}
      {!watch.runs.length && !watch.lastError && (
        <p className="gg-note">
          {watch.checkedAt ? "Nessuna esecuzione conclusa con un esito disponibile." : "Scegli «Controlla ora» per vedere le ultime esecuzioni concluse."}
        </p>
      )}
      {failed.length > 0 && (
        <ul aria-label="Workflow non riusciti">
          {failed.map((run) => <Run key={run.id} repository={watch.repository} run={run} />)}
        </ul>
      )}
      {passing.length > 0 && (
        <details className="gg-history">
          <summary>{passing.length} workflow {passing.length === 1 ? "riuscito" : "riusciti"}</summary>
          <ul>{passing.map((run) => <Run key={run.id} repository={watch.repository} run={run} />)}</ul>
        </details>
      )}
      {watch.changes.length > 0 && (
        <details className="gg-history">
          <summary>Errori e ripristini recenti ({watch.changes.length})</summary>
          <ol>
            {watch.changes.map(({ at, kind, run }) => (
              <li key={`${run.id}-${run.attempt}`}>
                <strong className={kind === "recovery" ? "gg-success" : "gg-failure"}>
                  {kind === "recovery" ? "Ripristinato" : "Non riuscito"}
                </strong>
                <a href={runUrl(watch.repository, run.id)} rel="noopener noreferrer" target="_blank">
                  <bdi>{run.name}</bdi> #{run.id}
                </a>
                {time(at)}
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

function Schedule({ watch, outputChannel, busy, onSave }: {
  watch: RepositoryWatch;
  outputChannel: string;
  busy: boolean;
  onSave: (minutes: number, notify: boolean) => void;
}) {
  const [minutes, setMinutes] = useState(String(watch.intervalMinutes));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const notify = new FormData(event.currentTarget).has("notify");
    onSave(Number(minutes), notify);
  }

  return (
    <details className="gg-schedule">
      <summary>
        {watch.intervalMinutes ? `Ogni ${watch.intervalMinutes} min` : "Solo manuale"}
        {watch.notify && " con notifiche"} · Modifica frequenza
      </summary>
      <form onSubmit={submit}>
        <label>
          Minuti (da {minMinutes} a {maxMinutes}, 0 per sospendere)
          <Input type="number" min={0} max={maxMinutes} required value={minutes}
            onChange={(event) => setMinutes(event.target.value)} />
        </label>
        <label className="gg-alert">
          <input type="checkbox" name="notify" defaultChecked={watch.notify} disabled={Number(minutes) < minMinutes} />
          Ricevi gli aggiornamenti della CI tramite {outputChannel}
        </label>
        <Button size="sm" type="submit" disabled={busy}>Salva frequenza</Button>
      </form>
    </details>
  );
}

export default function GitHubGuardianPage({ component, data }: MicrofrontendProps<GuardianData>) {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(data);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const actions = data?.actions;
  const watches = snapshot?.watches ?? [];
  const disabled = !actions || !snapshot?.configured || Boolean(busy);

  useEffect(() => setSnapshot(data), [data]);

  async function change(label: string, operation: () => Promise<Snapshot>) {
    setBusy(label);
    setError("");
    setNotice("");
    try {
      const updated = await operation();
      setSnapshot(updated);
      const checked = updated.watches.find((item) => item.id === label);
      if (checked) {
        const count = checked.changes.filter((change) => change.at === checked.checkedAt).length;
        setNotice(count ? `${count} ${count === 1 ? "variazione" : "variazioni"} della CI in ${checked.repository}.` : `Nessuna variazione della CI in ${checked.repository}.`);
      }

      return true;
    } catch (reason) {
      setError(checkError(reason));
      if (actions) await actions.refresh().then(setSnapshot, () => setNotice("Ricarica la pagina per verificare le modifiche."));

      return false;
    } finally {
      setBusy("");
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!actions) return;

    const form = event.currentTarget;
    const values = new FormData(form);
    const saved = await change("add", () => actions.add({
      repository: String(values.get("repository")).trim(),
      workflow: String(values.get("workflow")).trim() || null,
      branch: String(values.get("branch")).trim() || null,
    }));
    if (saved) form.reset();
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="GitHub Guardian"
      description="Segui i workflow non riusciti e verifica quando tornano a funzionare. I controlli leggono GitHub Actions senza apportare modifiche."
    >
      <div className="gg-board" aria-busy={Boolean(busy)}>
        {!snapshot && <p role="status">Caricamento dei monitoraggi…</p>}
        {snapshot && !snapshot.configured && <p role="alert">Imposta AGENT_OS_USER_ID per gestire i monitoraggi.</p>}
        <form className="gg-add" onSubmit={add}>
          <label>Repository<Input name="repository" placeholder="proprietario/repository" required spellCheck={false} /></label>
          <label>File o ID del workflow<Input name="workflow" placeholder="Tutti i workflow" spellCheck={false} /></label>
          <label>Ramo<Input name="branch" placeholder="Tutti i rami" spellCheck={false} /></label>
          <Button type="submit" disabled={disabled || watches.length >= maxWatches}>
            {busy === "add" ? "Salvataggio…" : "Segui repository"}
          </Button>
        </form>
        <p className="gg-note">
          {snapshot?.defaultMinutes
            ? `I nuovi controlli si ripetono ogni ${snapshot.defaultMinutes} minuti. Puoi sospenderli singolarmente.`
            : "I nuovi controlli sono manuali. Scegli «Modifica frequenza» per programmarli."}
        </p>
        {snapshot && snapshot.retryAt > Date.now() && <p className="gg-error">GitHub ha sospeso i controlli fino al {time(snapshot.retryAt)}.</p>}
        {snapshot && !snapshot.listening && watches.some((item) => item.intervalMinutes) && (
          <p className="gg-error">Il modulo è fermo. I controlli programmati riprenderanno al riavvio.</p>
        )}
        <div className="gg-row gg-heading">
          <h2>Monitoraggi <span>{watches.length} / {maxWatches}</span></h2>
          <Button variant="outline" size="sm" disabled={disabled} onClick={() => actions && void change("refresh", actions.refresh)}>
            {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
          </Button>
        </div>
        {error && <p className="gg-error" role="alert">{error}</p>}
        <p role="status">{notice}</p>
        {snapshot?.configured && !watches.length && <p className="gg-note">Aggiungi un repository per iniziare a seguire la CI.</p>}
        {watches.map((watch) => (
          <article key={watch.id}>
            <div className="gg-row">
              <div>
                <h3>{watch.repository}</h3>
                <p className="gg-note">{watch.workflow ?? "Tutti i workflow"} · {watch.branch ?? "Tutti i rami"}</p>
              </div>
              <div className="gg-buttons">
                <Button size="sm" disabled={disabled} onClick={() => actions && void change(watch.id, () => actions.check(watch.id))}>
                  {busy === watch.id ? "Controllo…" : "Controlla ora"}
                </Button>
                <Button variant="ghost" size="sm" disabled={disabled} onClick={() => {
                  if (actions && window.confirm(`Interrompere il monitoraggio di ${watch.repository} ed eliminarne la cronologia?`)) {
                    void change("remove", () => actions.remove(watch.id));
                  }
                }}>Rimuovi</Button>
              </div>
            </div>
            <p className="gg-note">
              {watch.checkedAt ? <>Ultimo controllo il {time(watch.checkedAt)}</> : "Nessun controllo finora"}
              {watch.nextCheckAt && <> · Prossimo controllo il {time(Math.max(watch.nextCheckAt, snapshot?.retryAt ?? 0))}</>}
            </p>
            <Schedule
              key={`${watch.intervalMinutes}-${watch.notify}`}
              watch={watch}
              outputChannel={snapshot?.outputChannel ?? "il canale configurato"}
              busy={disabled}
              onSave={(minutes, notify) => actions && void change("schedule", () => actions.schedule(watch.id, minutes, notify))}
            />
            <RunList watch={watch} />
          </article>
        ))}
      </div>
    </MicrofrontendFrame>
  );
}
