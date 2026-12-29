"use client";

import {
  Button,
  CardTitle,
  Input,
  MicrofrontendFrame,
  Notice,
  Switch,
  Textarea,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { GuardianData, RepositoryWatch, WorkflowRun } from "../../src/index.js";
import { maxMinutes, maxWatches, minMinutes } from "../../src/manifest.js";
import { reviewDraft, runUrl } from "../../src/review.js";

type Snapshot = Omit<GuardianData, "actions">;

const results = {
  success: "Riuscito",
  failure: "Non riuscito",
  timed_out: "Tempo scaduto",
  startup_failure: "Avvio non riuscito",
  action_required: "Intervento richiesto",
};

function checkError(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : reason;

  switch (message) {
    case "Enter a repository as owner/name.": return "Inserisci il repository nel formato proprietario/nome.";
    case "Use a workflow filename such as ci.yml or a numeric ID.": return "Usa il nome del file, ad esempio ci.yml, o l’ID numerico del workflow.";
    case "Enter a branch such as main or feature/login.": return "Inserisci un ramo, ad esempio main o feature/login.";
    case "Verify the repository, workflow and GitHub Actions read access.":
      return "Verifica il repository, il workflow e i permessi di lettura su GitHub Actions.";
    case "Sign in to the GitHub CLI on this server, or set GITHUB_TOKEN.":
      return "Il server non è collegato a GitHub. Accedi con gh auth login, oppure imposta GITHUB_TOKEN.";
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

const shortTime = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function time(at: number) {
  return <time dateTime={new Date(at).toISOString()}>{shortTime.format(at)}</time>;
}

function frequency(minutes: number) {
  if (!minutes) return "Solo quando lo chiedi";

  if (minutes % 1_440 === 0) return minutes === 1_440 ? "Ogni giorno" : `Ogni ${minutes / 1_440} giorni`;

  if (minutes % 60 === 0) return minutes === 60 ? "Ogni ora" : `Ogni ${minutes / 60} ore`;

  return `Ogni ${minutes} minuti`;
}

const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";
const noteStyle = "text-sm leading-6 text-muted-foreground";

function Fold({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details>
      <summary className="w-fit rounded-md text-sm leading-6 font-medium text-muted-foreground hover:text-foreground">{title}</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function Outcome({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <span className={cn("font-medium", ok ? "text-success" : "text-destructive")}>{children}</span>;
}

function RunLink({ repository, run }: { repository: string; run: WorkflowRun }) {
  return (
    <a
      className="font-medium underline-offset-4 hover:underline"
      href={runUrl(repository, run.id)}
      rel="noopener noreferrer"
      target="_blank"
    >
      <bdi>{run.name}</bdi> <span className="font-normal text-muted-foreground">#{run.id}</span>
    </a>
  );
}

function Run({ repository, run }: { repository: string; run: WorkflowRun }) {
  const ok = run.conclusion === "success";

  return (
    <li className="space-y-1.5 text-[15px] leading-6">
      <RunLink repository={repository} run={run} />
      <p className={noteStyle}>
        <Outcome ok={ok}>{results[run.conclusion]}</Outcome>
        {" · "}<bdi>{run.branch || "Nessun ramo"}</bdi> · tentativo {run.attempt}
      </p>
      {!ok && (
        <Fold title="Bozza di revisione per T3 Code">
          <p className={noteStyle}>Seleziona il testo e copialo. T3 Code non riceve nulla da qui.</p>
          <Textarea
            className="mt-2 max-w-3xl font-mono text-[13px]"
            aria-label={`Bozza di revisione per T3 Code, esecuzione ${run.id}`}
            rows={5}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
            value={reviewDraft(repository, run.id)}
          />
        </Fold>
      )}
    </li>
  );
}

function RunList({ watch }: { watch: RepositoryWatch }) {
  const failed = watch.runs.filter((run) => run.conclusion !== "success");
  const passing = watch.runs.filter((run) => run.conclusion === "success");

  return (
    <>
      {watch.lastError && <Notice tone="error" role={undefined}>{checkError(watch.lastError)}</Notice>}
      {!watch.runs.length && !watch.lastError && (
        <p className={noteStyle}>
          {watch.checkedAt ? "Nessuna esecuzione conclusa con un esito disponibile." : "Scegli «Controlla ora» per vedere le ultime esecuzioni concluse."}
        </p>
      )}
      {failed.length > 0 && (
        <ul aria-label="Workflow non riusciti" className="space-y-4">
          {failed.map((run) => <Run key={run.id} repository={watch.repository} run={run} />)}
        </ul>
      )}
      {passing.length > 0 && (
        <Fold title={`${passing.length} workflow ${passing.length === 1 ? "riuscito" : "riusciti"}`}>
          <ul className="space-y-4">{passing.map((run) => <Run key={run.id} repository={watch.repository} run={run} />)}</ul>
        </Fold>
      )}
      {watch.changes.length > 0 && (
        <Fold title="Errori e ripristini recenti">
          <ol className="divide-y">
            {watch.changes.map(({ at, kind, run }) => (
              <li key={`${run.id}-${run.attempt}`} className="flex flex-wrap items-baseline gap-x-4 py-2.5 text-sm leading-6">
                <Outcome ok={kind === "recovery"}>{kind === "recovery" ? "Ripristinato" : "Non riuscito"}</Outcome>
                <RunLink repository={watch.repository} run={run} />
                <span className="ml-auto text-muted-foreground">{time(at)}</span>
              </li>
            ))}
          </ol>
        </Fold>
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
  const [notify, setNotify] = useState(watch.notify);
  const periodic = Number(minutes) >= minMinutes;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSave(Number(minutes), notify && periodic);
  }

  return (
    <Fold title={`Controllo: ${frequency(watch.intervalMinutes).toLowerCase()}${watch.notify ? ", con avvisi" : ""}`}>
      <form onSubmit={submit} className="max-w-md space-y-5 pt-2 pb-4">
        <label className={fieldStyle}>
          Minuti tra due controlli
          <Input type="number" min={0} max={maxMinutes} required value={minutes}
            onChange={(event) => setMinutes(event.target.value)} />
          <span className="leading-6 font-normal text-muted-foreground">
            {periodic || Number(minutes) === 0
              ? `${frequency(Number(minutes))}. Scrivi 0 per i controlli manuali.`
              : `Da ${minMinutes} a ${maxMinutes}, oppure 0.`}
          </span>
        </label>
        <label className="flex items-center justify-between gap-6 text-[15px]">
          Avvisami tramite {outputChannel}
          <Switch checked={notify && periodic} disabled={!periodic} onChange={setNotify} />
        </label>
        <Button size="sm" variant="outline" type="submit" disabled={busy}>Salva</Button>
      </form>
    </Fold>
  );
}

export default function GitHubGuardianPage({ component, data }: MicrofrontendProps<GuardianData>) {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(data);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [adding, setAdding] = useState(false);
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
    if (!saved) return;

    form.reset();
    setAdding(false);
  }

  const showForm = Boolean(snapshot?.configured) && (adding || !watches.length);

  return (
    <MicrofrontendFrame
      component={component}
      title="GitHub Guardian"
      description="Scopri quali workflow di GitHub Actions falliscono e quando tornano a funzionare. Guardian legge soltanto."
      actions={watches.length > 0 && (
        <>
          <Button variant="ghost" disabled={disabled} onClick={() => actions && void change("refresh", actions.refresh)}>
            {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
          </Button>
          <Button
            variant={adding ? "outline" : "default"}
            aria-expanded={adding}
            disabled={disabled || (!adding && watches.length >= maxWatches)}
            onClick={() => setAdding(!adding)}
          >
            {adding ? "Chiudi" : "Segui un repository"}
          </Button>
        </>
      )}
    >
      <div className="space-y-10 [overflow-wrap:anywhere]" aria-busy={Boolean(busy)}>
        {!snapshot && <Notice role="status">Caricamento dei monitoraggi…</Notice>}
        {snapshot && !snapshot.configured && <Notice tone="error">Imposta AGENT_OS_USER_ID per gestire i monitoraggi.</Notice>}
        {snapshot && snapshot.retryAt > Date.now() && (
          <Notice tone="warning">GitHub ha sospeso i controlli fino al {time(snapshot.retryAt)}.</Notice>
        )}
        {snapshot && !snapshot.listening && watches.some((item) => item.intervalMinutes) && (
          <Notice tone="warning">Il modulo è fermo. I controlli programmati riprenderanno al riavvio.</Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {notice && <Notice role="status">{notice}</Notice>}
        <section hidden={!showForm}>
          <CardTitle className="mb-5">Segui un repository</CardTitle>
          <form className="space-y-5" onSubmit={add}>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr]">
              <label className={fieldStyle}>Repository<Input name="repository" placeholder="proprietario/repository" required spellCheck={false} /></label>
              <label className={fieldStyle}>File o ID del workflow<Input name="workflow" placeholder="Tutti i workflow" spellCheck={false} /></label>
              <label className={fieldStyle}>Ramo<Input name="branch" placeholder="Tutti i rami" spellCheck={false} /></label>
            </div>
            <p className={noteStyle}>
              {snapshot?.defaultMinutes
                ? `Guardian controllerà ${frequency(snapshot.defaultMinutes).toLowerCase()}. Puoi cambiare la frequenza dopo.`
                : "I controlli partono quando li chiedi. Puoi programmarli dopo."}
            </p>
            <Button type="submit" disabled={disabled || watches.length >= maxWatches}>
              {busy === "add" ? "Salvataggio…" : "Segui repository"}
            </Button>
          </form>
        </section>
        {watches.length > 0 && (
          <div className="divide-y">
            {watches.map((watch) => (
              <article key={watch.id} className="space-y-4 py-7 first:pt-0">
                <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
                  <div className="min-w-0 flex-1 basis-64">
                    <h2 className="text-[17px] leading-6 font-semibold">{watch.repository}</h2>
                    <p className={noteStyle}>
                      {watch.workflow ?? "Tutti i workflow"}, {watch.branch ?? "tutti i rami"}
                      {" · "}{watch.checkedAt ? <>controllato il {time(watch.checkedAt)}</> : "mai controllato"}
                      {watch.nextCheckAt && <> · prossimo controllo il {time(Math.max(watch.nextCheckAt, snapshot?.retryAt ?? 0))}</>}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={disabled} onClick={() => actions && void change(watch.id, () => actions.check(watch.id))}>
                      {busy === watch.id ? "Controllo…" : "Controlla ora"}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={disabled} onClick={() => {
                      if (actions && window.confirm(`Interrompere il monitoraggio di ${watch.repository} ed eliminarne la cronologia?`)) {
                        void change("remove", () => actions.remove(watch.id));
                      }
                    }}>Rimuovi</Button>
                  </div>
                </div>
                <RunList watch={watch} />
                <Schedule
                  key={`${watch.intervalMinutes}-${watch.notify}`}
                  watch={watch}
                  outputChannel={snapshot?.outputChannel ?? "il canale configurato"}
                  busy={disabled}
                  onSave={(minutes, notify) => actions && void change("schedule", () => actions.schedule(watch.id, minutes, notify))}
                />
              </article>
            ))}
          </div>
        )}
      </div>
    </MicrofrontendFrame>
  );
}
