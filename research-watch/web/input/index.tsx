"use client";

import { Button, Input, MicrofrontendFrame, type MicrofrontendProps } from "@plaios/microfrontend";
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

function time(at: number, withTime = true) {
  const date = new Date(at);

  return (
    <time dateTime={date.toISOString()}>
      {withTime ? date.toLocaleString("it-IT") : date.toLocaleDateString("it-IT", { dateStyle: "medium", timeZone: "UTC" })}
    </time>
  );
}

function Citation({ source }: { source: Source }) {
  return (
    <li className="rw-citation">
      <p className="rw-meta">
        <bdi>{new URL(source.url).hostname}</bdi>
        {source.publishedAt ? <>Pubblicato il {time(source.publishedAt, false)}</> : <>Trovato il {time(source.foundAt)}</>}
      </p>
      <h3>
        <a href={source.url} target="_blank" rel="noopener noreferrer nofollow">
          <bdi>{source.title}</bdi> <span aria-hidden="true">↗</span>
        </a>
      </h3>
      {source.snippet && <p dir="auto">{source.snippet}</p>}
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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save(Number(minutes), new FormData(event.currentTarget).has("notify"));
  }

  return (
    <details className="rw-schedule">
      <summary>
        {topic.intervalMinutes ? `Ogni ${topic.intervalMinutes} min` : "Solo manuale"}
        {topic.notify && " con notifiche"} · Modifica frequenza
      </summary>
      <form onSubmit={submit}>
        <label>
          Minuti (da {minMinutes} a {maxMinutes}, 0 per sospendere)
          <Input type="number" min={0} max={maxMinutes} value={minutes} required
            onChange={(event) => setMinutes(event.target.value)} />
        </label>
        <label className="rw-alert">
          <input type="checkbox" name="notify" disabled={Number(minutes) < minMinutes} defaultChecked={topic.notify} />
          Ricevi avvisi sulle nuove fonti tramite {outputChannel}
        </label>
        <Button type="submit" size="sm" disabled={disabled}>Salva frequenza</Button>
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
    if (await change("add", () => actions.add({ topic }))) form.reset();
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Research Watch"
      description="Segui un argomento e raccogli le fonti più recenti in un’unica lista di lettura."
    >
      <div className="rw-board" aria-busy={Boolean(busy)}>
        {!snapshot && <p role="status">Caricamento degli argomenti…</p>}
        {snapshot && !snapshot.configured && <p role="alert">Imposta AGENT_OS_USER_ID per gestire gli argomenti.</p>}
        {error && <p className="rw-error" role="alert">{error}</p>}
        <div className="rw-layout">
          <aside>
            <form onSubmit={add} className="rw-add">
              <label>Nuovo argomento
                <Input name="topic" placeholder="Accumulo fotovoltaico" required maxLength={maxTopicLength} />
              </label>
              <Button type="submit" disabled={disabled || topics.length >= maxTopics}>
                {busy === "add" ? "Salvataggio…" : "Segui argomento"}
              </Button>
              <p className="rw-note">
                Ogni ricerca invia l’argomento al servizio di ricerca web configurato.
                {snapshot?.defaultMinutes
                  ? ` Per i nuovi argomenti la ricerca si ripete ogni ${snapshot.defaultMinutes} minuti.`
                  : " Per i nuovi argomenti la ricerca è manuale."}
              </p>
            </form>
            <div className="rw-heading">
              <h2>Argomenti <span>{topics.length} / {maxTopics}</span></h2>
              <Button variant="ghost" size="sm" disabled={disabled} onClick={() => actions && void change("refresh", actions.refresh)}>
                {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
              </Button>
            </div>
            <nav aria-label="Argomenti seguiti">
              {topics.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={Boolean(busy)}
                  aria-current={item.id === topic.id}
                  onClick={() => {
                    setSelected(item.id);
                    setNotice("");
                    setError("");
                  }}
                >
                  <bdi>{item.topic}</bdi>
                  <span className={item.lastError ? "rw-error" : ""}>{item.lastError ? "Errore" : item.sources.length}</span>
                </button>
              ))}
            </nav>
          </aside>
          <div className="rw-reading">
            {!topic && snapshot?.configured && (
              <div className="rw-empty">
                <h2>Crea la tua lista di lettura</h2>
                <p>Salva un argomento e scegli «Cerca ora» per trovare articoli recenti. Usa poche parole chiave precise.</p>
              </div>
            )}
            {topic && (
              <>
                <div className="rw-heading">
                  <h2><bdi>{topic.topic}</bdi></h2>
                  <div className="rw-buttons">
                    <Button disabled={disabled} size="sm" onClick={() => actions && void change("check", () => actions.check(topic.id))}>
                      {busy === "check" ? "Ricerca…" : "Cerca ora"}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={disabled} onClick={() => {
                      if (actions && window.confirm(`Rimuovere «${topic.topic}» e le fonti salvate?`)) {
                        void change("remove", () => actions.remove(topic.id));
                      }
                    }}>Rimuovi</Button>
                  </div>
                </div>
                <p className="rw-note">
                  {topic.checkedAt ? <>Ultima ricerca il {time(topic.checkedAt)}</> : "Nessuna ricerca finora"}
                  {topic.nextCheckAt && <> · Prossima ricerca il {time(topic.nextCheckAt)}</>}
                </p>
                <Schedule
                  key={`${topic.id}-${topic.intervalMinutes}-${topic.notify}`}
                  topic={topic}
                  outputChannel={snapshot?.outputChannel ?? "il canale configurato"}
                  disabled={disabled}
                  save={(minutes, notify) => actions && void change("schedule", () => actions.schedule(topic.id, minutes, notify))}
                />
                {!snapshot?.listening && topic.intervalMinutes > 0 && (
                  <p className="rw-error">Il modulo è fermo. Le ricerche programmate riprenderanno al riavvio.</p>
                )}
                {topic.lastError && searchError(topic.lastError) !== error && <p className="rw-error">{searchError(topic.lastError)}</p>}
                <p role="status">{notice}</p>
                {topic.sources.length > 0 && (
                  <ol aria-label="Fonti salvate">
                    {topic.sources.map((source) => <Citation key={source.url} source={source} />)}
                  </ol>
                )}
                {!topic.sources.length && !topic.lastError && (
                  <p className="rw-empty">
                    {topic.checkedAt
                      ? "Nessuna fonte pertinente nell’ultima settimana. Riprova più tardi o amplia l’argomento."
                      : "Scegli «Cerca ora» per trovare fonti pertinenti dell’ultima settimana."}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </MicrofrontendFrame>
  );
}
