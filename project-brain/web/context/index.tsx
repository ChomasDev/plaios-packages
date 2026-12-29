"use client";

import { useEffect, useState } from "react";
import {
  Button,
  ConfigurationEditor,
  Input,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { ProjectDashboard, ProjectInput } from "../../src/index.js";
import type { BranchTurns, Snapshot } from "../../src/view.js";
import { EntryForm, request } from "./form.js";

type View = "Notes" | "Reminders" | "Topics";
type Note = Snapshot["entries"][number];

const views = { Notes: "Note", Reminders: "Promemoria", Topics: "Argomenti" };
const kinds = { fact: "Fatto", decision: "Decisione", reminder: "Promemoria" };
const statuses: Record<string, string> = { active: "Attivo", paused: "In pausa", cooldown: "In attesa", expired: "Scaduto" };
const articles = { fact: "il fatto", decision: "la decisione", reminder: "il promemoria", topic: "l’argomento" };

const day = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium" });
const moment = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" });

function ReminderDetails({ entry }: { entry: Note }) {
  const next = entry.lastShown && entry.cooldownHours
    ? new Date(Date.parse(entry.lastShown) + entry.cooldownHours * 3_600_000) : undefined;

  return (
    <div className="pb-schedule">
      <span>Quando scrivi “{entry.trigger}”</span>
      <span>{entry.status === "cooldown" && next
        ? "Di nuovo disponibile il " + moment.format(next)
        : statuses[entry.status] ?? "Stato non disponibile"}</span>
      {entry.expiresAt && <span>Scade il {moment.format(new Date(entry.expiresAt))}</span>}
    </div>
  );
}

function Remove({ item, onRemove }: { item: keyof typeof articles; onRemove(): void }) {
  const [confirm, setConfirm] = useState(false);

  if (!confirm) {
    return <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>Elimina</Button>;
  }

  return (
    <span className="pb-actions">
      <Button variant="destructive" size="sm" onClick={onRemove}>
        Elimina {articles[item]} per sempre
      </Button>
      <Button variant="outline" size="sm" onClick={() => setConfirm(false)}>Annulla</Button>
    </span>
  );
}

export default function ProjectBrainPage({
  component,
  data,
  onSaveConfig,
}: MicrofrontendProps<ProjectDashboard>) {
  const [snapshot, setSnapshot] = useState(data?.snapshot);
  const [view, setView] = useState<View>("Notes");
  const [project, setProject] = useState("");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<{ id: string; turns: BranchTurns }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const actions = data?.actions;

  useEffect(() => {
    setSnapshot(data?.snapshot);
    setExpanded(undefined);
  }, [data?.snapshot]);

  async function perform(task: () => Promise<void>) {
    setError(undefined);
    setNotice(undefined);
    setBusy(true);

    try {
      await task();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "";

      if (message === "expiresAt must be a valid future timestamp.") {
        setError("Scegli una data di scadenza futura.");
      } else if (message.startsWith("Use 1–") && message.includes("without credentials")) {
        setError("Verifica la lunghezza dei campi e rimuovi eventuali credenziali.");
      } else {
        setError("Operazione non riuscita. Aggiorna la memoria del progetto e riprova.");
      }
    } finally {
      setBusy(false);
    }
  }

  const projects = snapshot?.projects.map((item) => item.name) ?? [];
  const selected = projects.includes(project) ? project : "";
  const needle = query.trim().toLocaleLowerCase();
  const matches = (name: string | null, content: string) =>
    (!selected || name === selected) &&
    [name, content].join(" ").toLocaleLowerCase().includes(needle);
  const notes = snapshot?.entries.filter((note) =>
    matches(note.project, [note.text, note.trigger].join(" ")),
  ) ?? [];
  const topics = snapshot?.branches.filter((topic) => matches(topic.project, topic.title)) ?? [];
  const filtered = notes.filter((note) => (note.kind === "reminder") === (view === "Reminders"));
  const counts = {
    Notes: notes.filter((note) => note.kind !== "reminder").length,
    Reminders: notes.filter((note) => note.kind === "reminder").length,
    Topics: topics.length,
  };

  function edit(input: ProjectInput) {
    if (!actions) return;

    void perform(async () => {
      const next = await actions.edit(input);
      setSnapshot(next);

      if (["fact", "decision", "remind"].includes(input.action)) {
        setAdding(false);
        setQuery("");
        setView(input.action === "remind" ? "Reminders" : "Notes");
        setProject(input.project ?? "");
      }

      if (expanded?.id === input.id) setExpanded(undefined);

      setNotice(input.action === "forget" ? "Voce eliminata da Project Brain." : "Modifica salvata.");
    });
  }

  function showTopic(id: string) {
    if (expanded?.id === id) return setExpanded(undefined);

    if (actions) {
      void perform(async () => {
        setExpanded({ id, turns: await actions.open(id) });
      });
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Project Brain"
      description="Conserva le decisioni di ogni progetto, rileggi le conversazioni e imposta promemoria per quando riprenderai un argomento."
    >
      <div className="pb-workspace">
        {!actions || !snapshot ? (
          <p role="status">Configura l’utente web in PLAIOS per gestire la memoria dei progetti.</p>
        ) : (
          <>
            <fieldset className="pb-tools" disabled={busy}>
              <select aria-label="Filtra per progetto" value={selected} onChange={(event) => setProject(event.target.value)}>
                <option value="">Tutti i progetti</option>
                {projects.map((name) => <option key={name}>{name}</option>)}
              </select>
              <Input
                type="search"
                aria-label="Cerca nella memoria"
                placeholder="Cerca note, parole chiave e argomenti"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <Button variant="outline" onClick={() => void perform(async () => {
                setSnapshot(await actions.refresh());
                setExpanded(undefined);
                setNotice("Memoria aggiornata.");
              })}>Aggiorna</Button>
              <Button onClick={() => setAdding(!adding)} aria-expanded={adding}>
                {adding ? "Chiudi modulo" : "Nuova voce"}
              </Button>
            </fieldset>

            {adding && (
              <EntryForm
                project={selected}
                projects={projects}
                busy={busy}
                reminder={view === "Reminders"}
                onClose={() => setAdding(false)}
                onSave={edit}
              />
            )}

            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            <span className="sr-only" role="status">{busy ? "Aggiornamento in corso" : notice}</span>

            <fieldset disabled={busy} className="pb-ledger" aria-busy={busy}>
              <div className="pb-views" role="group" aria-label="Scegli il tipo di voce">
                {(["Notes", "Reminders", "Topics"] as const).map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={name === view}
                    onClick={() => setView(name)}
                  >
                    {views[name]} <span>{counts[name]}</span>
                  </button>
                ))}
              </div>

              {!counts[view] && (
                <div className="pb-empty">
                  {needle || selected ? (
                    <>
                      <p>Nessun risultato in «{views[view]}».</p>
                      <Button variant="outline" size="sm" onClick={() => {
                        setQuery("");
                        setProject("");
                      }}>Azzera filtri</Button>
                    </>
                  ) : view === "Topics" ? (
                    <p>Qui troverai le parti delle conversazioni che trattano lo stesso argomento.</p>
                  ) : (
                    <>
                      <p>{view === "Notes"
                        ? "Salva un fatto o una decisione sul progetto."
                        : "Scegli le parole che faranno comparire il promemoria in chat."}</p>
                      {!adding && <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                        {view === "Notes" ? "Aggiungi nota" : "Aggiungi promemoria"}
                      </Button>}
                    </>
                  )}
                </div>
              )}

              {view !== "Topics" && filtered.map((note) => (
                <article key={note.id} className="pb-row">
                  <div className="pb-ref">
                    <strong>{note.project ?? "Tutti i progetti"}</strong>
                    <span>{kinds[note.kind]}</span>
                    <time dateTime={note.createdAt}>{day.format(new Date(note.createdAt))}</time>
                  </div>
                  <div className="pb-body">
                    <p>{note.text}</p>
                    {note.kind === "reminder" && <ReminderDetails entry={note} />}
                  </div>
                  <div className="pb-actions">
                    {note.kind === "reminder" && note.status !== "expired" && (
                      <Button variant="outline" size="sm" onClick={() =>
                        edit(request(note.status === "paused" ? "resume" : "pause", note.id))
                      }>{note.status === "paused" ? "Riprendi" : "Metti in pausa"}</Button>
                    )}
                    <Remove item={note.kind} onRemove={() => edit(request("forget", note.id))} />
                  </div>
                </article>
              ))}

              {view === "Topics" && topics.map((topic) => (
                <article key={topic.id} className="pb-row">
                  <div className="pb-ref">
                    <strong>{topic.project ?? "Conversazione"}</strong>
                    <span>{topic.count} {topic.count === 1 ? "scambio" : "scambi"}</span>
                    <time dateTime={topic.updatedAt}>{day.format(new Date(topic.updatedAt))}</time>
                  </div>
                  <div className="pb-body">
                    <button
                      type="button"
                      className="pb-topic"
                      aria-expanded={expanded?.id === topic.id}
                      onClick={() => showTopic(topic.id)}
                    >
                      <span aria-hidden>{expanded?.id === topic.id ? "−" : "+"}</span>{topic.title}
                    </button>
                    {expanded?.id === topic.id && (
                      <ol className="pb-thread">
                        {expanded.turns.map((turn) => (
                          <li key={turn.at}>
                            <time dateTime={turn.at}>{moment.format(new Date(turn.at))}</time>
                            <p>{turn.question}</p>
                            <p>{turn.answer}</p>
                          </li>
                        ))}
                        {!expanded.turns.length && <li>Non ci sono più estratti. Aggiorna l’elenco.</li>}
                      </ol>
                    )}
                  </div>
                  <Remove item="topic" onRemove={() => edit(request("forget", topic.id))} />
                </article>
              ))}
            </fieldset>
          </>
        )}

        <details className="pb-settings">
          <summary>Limiti del contesto e della cronologia</summary>
          <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        </details>
      </div>
    </MicrofrontendFrame>
  );
}
