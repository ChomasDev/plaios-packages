"use client";

import {
  Button,
  CardTitle,
  Empty,
  Input,
  MicrofrontendFrame,
  Notice,
  Switch,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useState, type FormEvent } from "react";
import type { ResearchData, Source, Topic } from "../../src/index.js";
import { maxMinutes, maxTopicLength, maxTopics, minMinutes } from "../../src/manifest.js";

type Snapshot = Omit<ResearchData, "actions">;

function searchError(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : reason;

  switch (message) {
    case "This topic is already being watched.": return "Segui già questo argomento.";
    case "Enter a topic or keywords up to 160 characters, without URLs.":
      return "Scrivi un argomento o alcune parole chiave senza link, fino a 160 caratteri.";
    case "Enable a web.search provider that permits unattended searches.":
      return "Attiva un servizio web.search che consenta le ricerche automatiche.";
    case "Web search did not respond within 30 seconds.": return "La ricerca non ha risposto entro 30 secondi.";
    case "Web search returned unreadable results.": return "Il servizio ha restituito risultati illeggibili.";
    case "Web search failed. Check the provider and try again.": return "Ricerca non riuscita. Controlla il servizio di ricerca e riprova.";
    case "Choose 0 for manual searches or an interval of 30–10080 minutes.":
      return "Scegli 0 per le ricerche manuali o un intervallo da 30 a 10080 minuti.";
    case "Alerts require a periodic search.": return "Per ricevere notifiche, programma una ricerca periodica.";
    default: return "Non ho potuto aggiornare Research Watch. Controlla le impostazioni e riprova.";
  }
}

const shortTime = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const publicationDate = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeZone: "UTC" });

function time(at: number, format = shortTime) {
  return <time dateTime={new Date(at).toISOString()}>{format.format(at)}</time>;
}

function frequency(minutes: number) {
  if (!minutes) return "Solo quando lo chiedi";

  if (minutes % 1_440 === 0) return minutes === 1_440 ? "Ogni giorno" : `Ogni ${minutes / 1_440} giorni`;

  if (minutes % 60 === 0) return minutes === 60 ? "Ogni ora" : `Ogni ${minutes / 60} ore`;

  return `Ogni ${minutes} minuti`;
}

const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";
const noteStyle = "text-sm leading-6 text-muted-foreground";

function Citation({ source }: { source: Source }) {
  return (
    <li className="space-y-1 py-5">
      <h3 className="text-[17px] leading-6 font-semibold text-pretty">
        <a
          className="underline-offset-4 hover:underline"
          href={source.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
        >
          <bdi>{source.title}</bdi>
        </a>
      </h3>
      <p className={noteStyle}>
        <bdi>{new URL(source.url).hostname}</bdi>
        {" · "}{source.publishedAt ? time(source.publishedAt, publicationDate) : <>trovato il {time(source.foundAt)}</>}
      </p>
      {source.snippet && <p dir="auto" className="max-w-[70ch] text-[15px] leading-6">{source.snippet}</p>}
    </li>
  );
}

function Schedule({ topic, outputChannel, disabled, save }: {
  topic: Topic;
  outputChannel: string;
  disabled: boolean;
  save: (minutes: number, notify: boolean) => void;
}) {
  const [minutes, setMinutes] = useState(String(topic.intervalMinutes));
  const [notify, setNotify] = useState(topic.notify);
  const periodic = Number(minutes) >= minMinutes;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save(Number(minutes), notify && periodic);
  }

  return (
    <details className="mt-3">
      <summary className="w-fit rounded-md text-sm leading-6 font-medium text-muted-foreground hover:text-foreground">
        Ricerca: {frequency(topic.intervalMinutes).toLowerCase()}{topic.notify && ", con avvisi"}
      </summary>
      <form onSubmit={submit} className="max-w-md space-y-5 py-4">
        <label className={fieldStyle}>
          Minuti tra due ricerche
          <Input type="number" min={0} max={maxMinutes} value={minutes} required
            onChange={(event) => setMinutes(event.target.value)} />
          <span className="leading-6 font-normal text-muted-foreground">
            {periodic || Number(minutes) === 0
              ? `${frequency(Number(minutes))}. Scrivi 0 per le ricerche manuali.`
              : `Da ${minMinutes} a ${maxMinutes}, oppure 0.`}
          </span>
        </label>
        <label className="flex items-center justify-between gap-6 text-[15px]">
          Avvisami tramite {outputChannel}
          <Switch checked={notify && periodic} disabled={!periodic} onChange={setNotify} />
        </label>
        <Button type="submit" size="sm" variant="outline" disabled={disabled}>Salva</Button>
      </form>
    </details>
  );
}

export default function ResearchWatchPage({ component, data }: MicrofrontendProps<ResearchData>) {
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(data);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const topics = snapshot?.topics ?? [];
  const topic = topics.find((item) => item.id === selected) ?? topics[0];
  const actions = data?.actions;
  const disabled = !actions || !snapshot?.configured || Boolean(busy);

  useEffect(() => setSnapshot(data), [data]);

  async function change(label: string, operation: () => Promise<Snapshot>) {
    setBusy(label);
    setError("");
    setNotice("");
    try {
      const updated = await operation();
      setSnapshot(updated);
      if (label === "add") setSelected(updated.topics.at(-1)?.id ?? "");

      if (label === "check") {
        const checked = updated.topics.find((item) => item.id === topic.id);
        const count = checked?.sources.filter((source) => source.foundAt === checked.checkedAt).length ?? 0;
        const saved = count === 1 ? "Salvata una nuova fonte." : `Salvate ${count} nuove fonti.`;
        setNotice(count ? saved : "Nessuna nuova fonte per questa ricerca.");
      }

      return true;
    } catch (reason) {
      setError(searchError(reason));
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
    const topic = String(new FormData(form).get("topic")).trim();
    if (!await change("add", () => actions.add({ topic }))) return;

    form.reset();
    setAdding(false);
  }

  function open(id: string) {
    setSelected(id);
    setNotice("");
    setError("");
  }

  const showForm = Boolean(snapshot?.configured) && (adding || !topics.length);

  return (
    <MicrofrontendFrame
      component={component}
      title="Research Watch"
      description="Segui un argomento e ritrova qui le fonti più recenti."
      actions={topics.length > 0 && (
        <>
          <Button variant="ghost" disabled={disabled} onClick={() => actions && void change("refresh", actions.refresh)}>
            {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
          </Button>
          <Button
            variant="outline"
            aria-expanded={adding}
            disabled={disabled || (!adding && topics.length >= maxTopics)}
            onClick={() => setAdding(!adding)}
          >
            {adding ? "Chiudi" : "Nuovo argomento"}
          </Button>
        </>
      )}
    >
      <div className="space-y-10 [overflow-wrap:anywhere]" aria-busy={Boolean(busy)}>
        {!snapshot && <Notice role="status">Caricamento degli argomenti…</Notice>}
        {snapshot && !snapshot.configured && <Notice tone="error">Imposta AGENT_OS_USER_ID per gestire gli argomenti.</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
        <form hidden={!showForm} onSubmit={add} className="max-w-2xl space-y-2">
          <label htmlFor="rw-topic" className="block text-sm font-medium">Che cosa vuoi seguire?</label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="rw-topic"
              name="topic"
              className="flex-1 basis-60"
              placeholder="Accumulo fotovoltaico"
              required
              maxLength={maxTopicLength}
            />
            <Button type="submit" size="lg" disabled={disabled || topics.length >= maxTopics}>
              {busy === "add" ? "Salvataggio…" : "Segui argomento"}
            </Button>
          </div>
          <p className={noteStyle}>
            Usa poche parole precise. Ogni ricerca le invia al servizio di ricerca web configurato
            {snapshot?.defaultMinutes ? ` e si ripete ${frequency(snapshot.defaultMinutes).toLowerCase()}.` : "."}
          </p>
        </form>
        {topic && (
          <div className="grid items-start gap-x-14 gap-y-10 md:grid-cols-[minmax(12rem,17rem)_minmax(0,1fr)]">
            {topics.length > 1 && (
              <nav aria-label="Argomenti seguiti" className="divide-y">
                {topics.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={Boolean(busy)}
                    aria-current={item.id === topic.id}
                    onClick={() => open(item.id)}
                    className="flex w-full items-baseline justify-between gap-4 py-3 text-left text-[15px] md:first:pt-0 leading-6 text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-[current=true]:font-semibold aria-[current=true]:text-foreground"
                  >
                    <bdi>{item.topic}</bdi>
                    <span className={cn("shrink-0 text-sm font-normal", item.lastError && "text-destructive")}>
                      {item.lastError ? "Errore" : item.sources.length}
                    </span>
                  </button>
                ))}
              </nav>
            )}
            <section className={cn("min-w-0", topics.length === 1 && "md:col-span-2")}>
              <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
                <div className="min-w-0 flex-1 basis-64">
                  <CardTitle><bdi>{topic.topic}</bdi></CardTitle>
                  <p className={noteStyle}>
                    {topic.checkedAt ? <>Ultima ricerca il {time(topic.checkedAt)}</> : "Nessuna ricerca finora"}
                    {topic.nextCheckAt && <> · prossima il {time(topic.nextCheckAt)}</>}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" disabled={disabled} onClick={() => actions && void change("check", () => actions.check(topic.id))}>
                    {busy === "check" ? "Ricerca…" : "Cerca ora"}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={disabled} onClick={() => {
                    if (actions && window.confirm(`Rimuovere «${topic.topic}» e le fonti salvate?`)) {
                      void change("remove", () => actions.remove(topic.id));
                    }
                  }}>Rimuovi</Button>
                </div>
              </div>
              <Schedule
                key={`${topic.id}-${topic.intervalMinutes}-${topic.notify}`}
                topic={topic}
                outputChannel={snapshot?.outputChannel ?? "il canale configurato"}
                disabled={disabled}
                save={(minutes, notify) => actions && void change("schedule", () => actions.schedule(topic.id, minutes, notify))}
              />
              <div className="mt-3 space-y-3 empty:hidden">
                {!snapshot?.listening && topic.intervalMinutes > 0 && (
                  <Notice tone="warning">Il modulo è fermo. Le ricerche programmate riprenderanno al riavvio.</Notice>
                )}
                {topic.lastError && searchError(topic.lastError) !== error && (
                  <Notice tone="error" role={undefined}>{searchError(topic.lastError)}</Notice>
                )}
                {notice && <Notice role="status">{notice}</Notice>}
              </div>
              {topic.sources.length > 0 && (
                <ol aria-label="Fonti salvate" className="mt-3 divide-y">
                  {topic.sources.map((source) => <Citation key={source.url} source={source} />)}
                </ol>
              )}
              {!topic.sources.length && !topic.lastError && (
                <Empty title={topic.checkedAt ? "Nessuna fonte nell’ultima settimana" : "Ancora nessuna fonte"}>
                  {topic.checkedAt
                    ? "Riprova più tardi o usa parole più generali."
                    : "Scegli «Cerca ora» per trovare gli articoli dell’ultima settimana."}
                </Empty>
              )}
            </section>
          </div>
        )}
      </div>
    </MicrofrontendFrame>
  );
}
