"use client";

import { Button, Input, MicrofrontendFrame, Textarea, type MicrofrontendProps } from "@plaios/microfrontend";
import { useEffect, useId, useState, type FormEvent } from "react";
import { compare, seriesKey } from "../../src/comparison.js";
import {
  engagementFields,
  stages,
  type Comparison,
  type CreatorStudioInput,
  type Episode,
  type StudioDashboard,
} from "../../src/contracts.js";

type Save = (input: CreatorStudioInput) => Promise<boolean>;
type EditorProps = { episode: Episode; save: Save };

const stageLabels = {
  research: "Ricerca",
  scripting: "Sceneggiatura",
  production: "Produzione",
  ready: "Pronto",
  published: "Pubblicato",
};

const metricLabels = {
  views: "Visualizzazioni",
  likes: "Mi piace",
  comments: "Commenti",
  shares: "Condivisioni",
  saves: "Salvataggi",
};

function saveError(reason: unknown) {
  switch (reason instanceof Error ? reason.message : reason) {
    case "Supply up to 12 hooks.": return "Inserisci al massimo 12 aperture.";
    case "Use one distinct opening per line.": return "Scrivi un’apertura diversa per ogni riga.";
    case "Save the script and select a hook before marking this episode ready.":
      return "Per segnare l’episodio come pronto, salva il copione e scegli un’apertura.";
    case "Save a filename, path or reference without embedded content.":
      return "Inserisci il nome del file, il percorso o un link senza incorporare il contenuto.";
    case "Provide the original HTTPS link for an episode without a recorded publication.":
      return "Usa il link HTTPS originale e verifica che la pubblicazione non sia già registrata.";
    case "Use the configured TikTok research tool through the host or add notes manually.":
      return "Avvia la ricerca su TikTok dall’host o aggiungi le note a mano.";
    case "TikTok research failed. No references were saved.":
      return "Ricerca su TikTok non riuscita. Non sono stati salvati riferimenti.";
    default: return "Non ho potuto confermare la modifica. Aggiorna l’elenco e controlla l’episodio prima di riprovare.";
  }
}

function nextTest({ entries, viewDifference }: Comparison): string {
  const first = entries[0];

  if (!first) return "Scegli un’apertura e annota le visualizzazioni a un intervallo fisso dalla pubblicazione. Avrai un riferimento per i prossimi episodi.";

  const interval = first.windowHours ? first.windowHours + " h" : "un intervallo fisso";

  if (entries.length === 1) {
    return `Prova un’altra apertura e pubblica alla stessa ora. Per entrambi gli episodi, annota le visualizzazioni dopo ${interval}.`;
  }

  if (viewDifference === null) {
    return "Prima di confrontare le aperture, misura le visualizzazioni di ogni episodio a parità di ore dalla pubblicazione.";
  }

  const opening = viewDifference && first.hook
    ? `Confronta l’apertura di «${first.title}» con una nuova.`
    : "Nel prossimo episodio cambia solo l’apertura.";

  return `${opening} Mantieni lo stesso formato e orario di pubblicazione e confronta le visualizzazioni dopo ${interval}.`;
}

function onForm(save: Save, build: (values: Record<string, string>) => CreatorStudioInput) {
  return async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const input = build(values);
    const saved = await save(input);

    if (saved && input.action !== "edit") form.reset();
  };
}

function when(value: string) {
  return new Date(value).toLocaleString("it-IT", { dateStyle: "medium", timeStyle: "short" });
}

export default function StudioPage({ component, data }: MicrofrontendProps<StudioDashboard>) {
  const [snapshot, setSnapshot] = useState(data);
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const actions = data?.actions;
  const listId = useId();
  useEffect(() => setSnapshot(data), [data]);

  const all = snapshot?.episodes ?? [];
  const series = new Map(all.map(({ series }) => [seriesKey(series), series]));
  const episodes = all.filter((item) => !filter || seriesKey(item.series) === filter);
  const selected = episodes.find(({ id }) => id === selectedId) ?? episodes[0];

  async function save(input?: CreatorStudioInput) {
    if (!actions || busy) return false;

    setBusy(input?.action ?? "refresh");
    setError("");
    try {
      if (!input) {
        setSnapshot(await actions.refresh());

        return true;
      }

      const episode = await actions.apply(input);
      setSnapshot((previous) => ({
        ownerConfigured: true,
        tools: previous?.tools ?? [],
        episodes: [episode, ...(previous?.episodes ?? []).filter(({ id }) => id !== episode.id)],
      }));
      setSelectedId(episode.id);
      setCreating(false);

      if (filter && filter !== seriesKey(episode.series)) setFilter("");

      return true;
    } catch (reason) {
      setError(saveError(reason));

      return false;
    } finally {
      setBusy("");
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Creator Studio"
      description="Crea una serie, segui la produzione e confronta le aperture degli episodi in base ai risultati che registri."
    >
      {!snapshot && <p role="status">Caricamento degli episodi…</p>}
      {snapshot && !snapshot.ownerConfigured && <p>Imposta AGENT_OS_USER_ID per aprire il tuo spazio privato.</p>}
      {snapshot?.ownerConfigured && (
        <fieldset className="creator-workspace" disabled={!actions || Boolean(busy)} aria-busy={Boolean(busy)}>
          <div className="creator-toolbar">
            <label>Serie
              <select value={filter} onChange={(event) => {
                setFilter(event.target.value);
                setCreating(false);
                setError("");
              }}>
                <option value="">Tutte le serie</option>
                {[...series].map(([key, title]) => <option key={key} value={key}>{title}</option>)}
              </select>
            </label>
            <Button onClick={() => { setCreating(true); setError(""); }}>Nuovo episodio</Button>
            <Button variant="outline" onClick={() => void save()}>Aggiorna</Button>
            <span role="status">{busy === "research" ? "Ricerca delle fonti…" : busy ? "Operazione in corso…" : ""}</span>
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="creator-layout">
            <aside>
              <h2>Episodi ({episodes.length})</h2>
              <nav aria-label="Episodi">
                {episodes.map((episode) => (
                  <button
                    key={episode.id}
                    aria-current={!creating && selected?.id === episode.id}
                    onClick={() => { setSelectedId(episode.id); setCreating(false); setError(""); }}
                  >
                    <span>{episode.series}</span>
                    <strong>{episode.title}</strong>
                    <span data-stage={episode.status}>{stageLabels[episode.status]}</span>
                  </button>
                ))}
              </nav>
              {!all.length && <p>Crea un episodio per iniziare una nuova serie.</p>}
              {snapshot.tools.length > 0 && (
                <details>
                  <summary>Strumenti disponibili</summary>
                  <ul>{snapshot.tools.map((id) => <li key={id}><code>{id}</code></li>)}</ul>
                  <p>Qui puoi avviare solo la ricerca su TikTok. Per gli altri strumenti usa la chat.</p>
                </details>
              )}
            </aside>

            {creating || !all.length ? (
              <section className="creator-section">
                <h2>Aggiungi un episodio</h2>
                <form onSubmit={onForm(save, ({ series, title, research }) => ({ action: "create", series, title, research }))}>
                  <label>Nome della serie
                    <Input name="series" required maxLength={120} list={listId} defaultValue={series.get(filter)} placeholder="go2match" />
                  </label>
                  <datalist id={listId}>
                    {[...series].map(([key, name]) => <option key={key} value={name} />)}
                  </datalist>
                  <label>Titolo dell’episodio<Input name="title" required maxLength={160} /></label>
                  <label>Ricerca iniziale (facoltativa)<Textarea name="research" maxLength={12000} /></label>
                  <div className="creator-actions">
                    <Button type="submit">Crea episodio</Button>
                    {all.length > 0 && <Button variant="ghost" onClick={() => setCreating(false)}>Annulla</Button>}
                  </div>
                </form>
              </section>
            ) : selected ? (
              <div className="creator-detail" key={selected.id}>
                <Draft episode={selected} save={save} canResearch={snapshot.tools.includes("tiktok.series")} />
                <Production episode={selected} save={save} />
                <Assets episode={selected} save={save} />
                <Results episode={selected} save={save} />
                <SeriesResults episodes={all.filter((item) => seriesKey(item.series) === seriesKey(selected.series))} />
              </div>
            ) : null}
          </div>
        </fieldset>
      )}
    </MicrofrontendFrame>
  );
}

function Draft({ episode, save, canResearch }: EditorProps & { canResearch: boolean }) {
  const episodeId = episode.id;

  return (
    <section className="creator-section">
      <h2>{episode.title}</h2>
      <form onSubmit={onForm(save, ({ title, research, script, hooks }) => ({
        action: "edit",
        episodeId,
        title,
        research,
        episodeScript: script,
        hooks: hooks.split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
      }))}>
        <label>Titolo dell’episodio<Input name="title" required defaultValue={episode.title} maxLength={160} /></label>
        <label>Note di ricerca e fonti<Textarea name="research" defaultValue={episode.research} maxLength={12000} /></label>
        {seriesKey(episode.series) === "go2match" && canResearch && (
          <details>
            <summary>Cerca riferimenti su TikTok</summary>
            <p>La ricerca usa le impostazioni dello strumento installato e può comportare costi. La bozza resta privata.</p>
            <Button size="sm" variant="outline" onClick={() => void save({ action: "research", episodeId })}>
              Avvia ricerca a pagamento su TikTok
            </Button>
          </details>
        )}
        {episode.briefs.map((brief, index) => (
          <details key={brief.at + index}>
            <summary>Riferimenti TikTok del {when(brief.at)}</summary>
            <p>{brief.beat}</p>
            <ul>
              {brief.references.map(({ url, views }, position) => (
                <li key={url + position}>
                  <a href={url} target="_blank" rel="noopener noreferrer">Fonte {position + 1}</a>
                  {views != null && ` · ${views.toLocaleString("it-IT")} visualizzazioni del video originale`}
                </li>
              ))}
            </ul>
          </details>
        ))}
        <label>Copione<Textarea name="script" rows={8} defaultValue={episode.script} maxLength={30000} placeholder="Scena, azione e voce narrante" /></label>
        <label>Aperture alternative (una per riga)<Textarea name="hooks" defaultValue={episode.hooks.join("\n")} placeholder="Scrivi fino a 12 aperture" /></label>
        <Button type="submit">Salva bozza</Button>
      </form>
      {episode.hooks.length > 0 && (
        <fieldset className="creator-hooks">
          <legend>Scegli l’apertura</legend>
          {episode.hooks.map((hook) => (
            <label key={hook}>
              <input
                type="radio"
                name={episodeId}
                checked={episode.selectedHook === hook}
                onChange={() => void save({ action: "select_hook", episodeId, hook })}
              />
              {hook}
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}

function Production({ episode, save }: EditorProps) {
  const episodeId = episode.id;

  return (
    <section className="creator-section">
      <h3>Produzione</h3>
      {episode.publication ? (
        <div>
          <p>Pubblicazione registrata il {when(episode.publication.recordedAt)} · <a href={episode.publication.url} target="_blank" rel="noopener noreferrer">Apri post</a></p>
          {episode.publication.hook && <p>Apertura usata · {episode.publication.hook}</p>}
        </div>
      ) : (
        <>
          <div className="creator-stages" role="group" aria-label="Fase di produzione">
            {stages.map((status) => (
              <button
                key={status}
                aria-pressed={episode.status === status}
                onClick={() => void save({ action: "set_status", episodeId, status })}
              >
                {stageLabels[status]}
              </button>
            ))}
          </div>
          <details>
            <summary>Registra un post già pubblicato</summary>
            <form onSubmit={onForm(save, ({ reference }) => ({ action: "record_publication", episodeId, reference }))}>
              <label>URL del post pubblicato<Input required type="url" name="reference" placeholder="https://" maxLength={2048} /></label>
              <p>Si salva solo il link. Nessun contenuto viene pubblicato o scaricato.</p>
              <Button type="submit" variant="outline">Registra pubblicazione</Button>
            </form>
          </details>
        </>
      )}
    </section>
  );
}

function Assets({ episode, save }: EditorProps) {
  const episodeId = episode.id;

  return (
    <section className="creator-section">
      <h3>Materiali e consegne</h3>
      <p>Salva i riferimenti ai file e annota le consegne. I file restano dove sono.</p>
      {episode.assets.map((asset) => (
        <article className="creator-asset" key={asset.id}>
          <strong>{asset.kind === "image" ? "Immagine" : "Video"}</strong> <code>{asset.reference}</code>
          {asset.deliveries.map(({ at, note }, index) => <p key={at + index}>{when(at)} · {note}</p>)}
          <details>
            <summary>Registra una consegna</summary>
            <form onSubmit={onForm(save, ({ delivery }) => ({
              action: "record_delivery",
              episodeId,
              assetId: asset.id,
              delivery,
            }))}>
              <label>Nota di consegna o ricevuta<Input required name="delivery" maxLength={1000} /></label>
              <Button type="submit" size="sm" variant="outline">Salva nota di consegna</Button>
            </form>
          </details>
        </article>
      ))}
      <form onSubmit={onForm(save, ({ kind, reference }) => ({
        action: "add_asset",
        episodeId,
        assetKind: kind === "image" ? "image" : "video",
        reference,
      }))}>
        <div className="creator-asset-input">
          <label>Formato<select name="kind"><option value="image">Immagine</option><option value="video">Video</option></select></label>
          <label>Nome del file, percorso o URL<Input required name="reference" maxLength={2048} /></label>
        </div>
        <Button type="submit" variant="outline">Aggiungi riferimento</Button>
      </form>
    </section>
  );
}

function Results({ episode, save }: EditorProps) {
  return (
    <section className="creator-section">
      <h3>Risultati registrati</h3>
      <p>Inserisci i dati che hai rilevato e lascia vuoti i valori sconosciuti. Non è collegato alcun servizio di analisi.</p>
      <form onSubmit={onForm(save, ({ views, windowHours, ...counts }) => ({
        action: "record_results",
        episodeId: episode.id,
        windowHours: windowHours ? Number(windowHours) : null,
        metrics: {
          views: Number(views),
          ...Object.fromEntries(engagementFields.map((key) => [key, counts[key] ? Number(counts[key]) : null])),
        },
      }))}>
        <div className="creator-counts">
          <label>Ore dalla pubblicazione<Input type="number" min={1} name="windowHours" /></label>
          <label>Visualizzazioni (obbligatorie)<Input type="number" min={0} required name="views" /></label>
          {engagementFields.map((key) => (
            <label key={key}>{metricLabels[key]}<Input type="number" name={key} min={0} /></label>
          ))}
        </div>
        <Button type="submit">Registra risultati</Button>
      </form>
      {episode.reports.length > 0 && (
        <details>
          <summary>Cronologia delle rilevazioni ({episode.reports.length})</summary>
          {episode.reports.map(({ recordedAt, metrics, windowHours, hook }, index) => (
            <article key={recordedAt + index}>
              <strong>{when(recordedAt)}</strong> {windowHours ? `dopo ${windowHours} h` : "· Intervallo sconosciuto"}
              {hook && <p>{hook}</p>}
              <p>{(["views", ...engagementFields] as const)
                .filter((key) => metrics[key] != null)
                .map((key) => metricLabels[key] + " " + metrics[key]?.toLocaleString("it-IT"))
                .join(" · ")}</p>
            </article>
          ))}
        </details>
      )}
    </section>
  );
}

function SeriesResults({ episodes }: { episodes: Episode[] }) {
  const [hours, setHours] = useState("");
  const windows = episodes.flatMap(({ reports }) => reports.flatMap((item) => item.windowHours ?? []));
  const comparison = compare(episodes, hours ? Number(hours) : null);
  const { entries, viewDifference } = comparison;

  return (
    <section className="creator-section">
      <h3>Confronto tra gli episodi</h3>
      <label>Intervallo di rilevazione
        <select value={hours} onChange={(event) => setHours(event.target.value)}>
          <option value="">Ultima rilevazione per episodio</option>
          {[...new Set(windows)].sort((a, b) => a - b).map((value) => <option key={value} value={value}>{value} {value === 1 ? "ora" : "ore"}</option>)}
        </select>
      </label>
      {entries.length > 0 && (
        <div className="creator-comparison">
          <table aria-label="Risultati della serie per episodio">
            <thead><tr><th>Episodio e apertura</th><th>Ore</th><th>Visualizzazioni</th><th>Interazioni (%)</th></tr></thead>
            <tbody>
              {entries.map((item) => (
                <tr key={item.episodeId}>
                  <th scope="row">{item.title}{item.hook && <small>{item.hook}</small>}</th>
                  <td data-label="Ore">{item.windowHours ?? "—"}</td>
                  <td data-label="Visualizzazioni">{item.metrics.views.toLocaleString("it-IT")}</td>
                  <td data-label="Interazioni">{item.engagementPercent == null ? "—" : item.engagementPercent.toLocaleString("it-IT") + "%"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>La percentuale di interazioni si calcola dividendo la somma di Mi piace, commenti, condivisioni e salvataggi per le visualizzazioni. Il trattino indica un dato mancante.</p>
          {viewDifference != null && <p>Differenza tra i primi due episodi · {viewDifference.toLocaleString("it-IT")} {viewDifference === 1 ? "visualizzazione" : "visualizzazioni"}</p>}
        </div>
      )}
      <div className="creator-next">
        <h3>Prossima prova</h3>
        <p>{nextTest(comparison)}</p>
      </div>
    </section>
  );
}
