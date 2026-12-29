"use client";

import {
  Button,
  CardTitle,
  Empty,
  Input,
  MicrofrontendFrame,
  Notice,
  Segmented,
  Select,
  Textarea,
  cn,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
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

const dateFormat = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function when(value: string) {
  return dateFormat.format(new Date(value));
}

const views = [
  { value: "draft", label: "Bozza" },
  { value: "production", label: "Produzione" },
  { value: "results", label: "Risultati" },
] as const;

type View = typeof views[number]["value"];

const fieldStyle = "grid min-w-0 content-start gap-1.5 text-sm font-medium";
const noteStyle = "max-w-[65ch] text-sm leading-6 text-muted-foreground";
const linkStyle = "font-medium text-primary underline-offset-4 hover:underline";

function Fold({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open}>
      <summary className="w-fit rounded-md text-sm leading-6 font-medium">{title}</summary>
      <div className="space-y-3 pt-3 pb-2">{children}</div>
    </details>
  );
}

export default function StudioPage({ component, data }: MicrofrontendProps<StudioDashboard>) {
  const [snapshot, setSnapshot] = useState(data);
  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<View>("draft");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const actions = data?.actions;
  const listId = useId();
  useEffect(() => setSnapshot(data), [data]);

  const all = snapshot?.episodes ?? [];
  const series = new Map(all.map(({ series }) => [seriesKey(series), series]));
  const episodes = all.filter((item) => !filter || seriesKey(item.series) === filter);
  const selected = episodes.find(({ id }) => id === selectedId) ?? episodes[0];
  const showDetail = creating || !all.length || Boolean(selectedId);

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

  function open(id?: string) {
    setSelectedId(id);
    setCreating(false);
    setError("");
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Creator Studio"
      description="Scrivi gli episodi, seguine la produzione e scopri quali aperture funzionano."
      actions={all.length > 0 && (
        <>
          <Button variant="ghost" disabled={!actions || Boolean(busy)} onClick={() => void save()}>
            {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
          </Button>
          <Button
            variant="outline"
            disabled={!actions || Boolean(busy)}
            onClick={() => { setCreating(true); setError(""); }}
          >
            Nuovo episodio
          </Button>
        </>
      )}
    >
      {!snapshot && <Notice role="status">Caricamento degli episodi…</Notice>}
      {snapshot && !snapshot.ownerConfigured && (
        <Empty title="Manca il proprietario">Imposta AGENT_OS_USER_ID per aprire il tuo spazio privato.</Empty>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {snapshot?.ownerConfigured && (
        <fieldset
          className="creator-workspace min-w-0 space-y-10 [overflow-wrap:anywhere]"
          disabled={!actions || Boolean(busy)}
          aria-busy={Boolean(busy)}
        >
          {/* Narrow windows show the list or one episode. Wide ones show both. */}
          <div className={cn("grid items-start gap-x-16 gap-y-8", all.length > 0 && "md:grid-cols-[minmax(13rem,17rem)_minmax(0,1fr)]")}>
            {all.length > 0 && (
              <div className={cn("min-w-0 space-y-3", showDetail && "max-md:hidden")}>
                <CardTitle>Episodi</CardTitle>
                {series.size > 1 && (
                  <Select aria-label="Serie" value={filter} onChange={(event) => {
                    setFilter(event.target.value);
                    open();
                  }}>
                    <option value="">Tutte le serie</option>
                    {[...series].map(([key, title]) => <option key={key} value={key}>{title}</option>)}
                  </Select>
                )}
                <nav aria-label="Episodi" className="divide-y md:max-h-[65vh] md:overflow-y-auto">
                  {episodes.map((episode) => (
                    <button
                      key={episode.id}
                      type="button"
                      className="block w-full py-3 text-left text-[15px] leading-6 outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring md:text-muted-foreground md:aria-[current=true]:text-foreground"
                      aria-current={!creating && selected?.id === episode.id}
                      onClick={() => open(episode.id)}
                    >
                      <strong className="block font-semibold">{episode.title}</strong>
                      <span className="block text-sm text-muted-foreground">{episode.series} · {stageLabels[episode.status]}</span>
                    </button>
                  ))}
                </nav>
              </div>
            )}

            <div className={cn("min-w-0", !showDetail && "max-md:hidden")}>
              {all.length > 0 && (
                <Button variant="ghost" size="sm" className="mb-4 -ml-3 md:hidden" onClick={() => open()}>
                  ‹ Tutti gli episodi
                </Button>
              )}
              {creating || !all.length ? (
                <section className="max-w-xl">
                  <CardTitle className="mb-5">{all.length ? "Nuovo episodio" : "Crea il primo episodio"}</CardTitle>
                  <form className="space-y-5" onSubmit={onForm(save, ({ series, title, research }) => ({ action: "create", series, title, research }))}>
                    <label className={fieldStyle}>Serie
                      <Input name="series" required maxLength={120} list={listId} defaultValue={series.get(filter)} placeholder="go2match" />
                    </label>
                    <datalist id={listId}>
                      {[...series].map(([key, name]) => <option key={key} value={name} />)}
                    </datalist>
                    <label className={fieldStyle}>Titolo dell’episodio<Input name="title" required maxLength={160} /></label>
                    <label className={fieldStyle}>Ricerca iniziale (facoltativa)<Textarea name="research" maxLength={12000} /></label>
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit">{busy === "create" ? "Creazione…" : "Crea episodio"}</Button>
                      {all.length > 0 && <Button variant="ghost" onClick={() => setCreating(false)}>Annulla</Button>}
                    </div>
                  </form>
                </section>
              ) : selected ? (
                <div key={selected.id} className="space-y-6">
                  <div className="space-y-4">
                    <div>
                      <h2 className="text-xl leading-7 font-semibold tracking-[-0.02em]">{selected.title}</h2>
                      <p className="text-sm leading-6 text-muted-foreground">{selected.series} · {stageLabels[selected.status]}</p>
                    </div>
                    <Segmented label="Sezione dell’episodio" value={view} options={views} onChange={(next) => setView(next)} />
                  </div>
                  {/* Hidden, not unmounted, so unsaved text survives a change of section. */}
                  <div hidden={view !== "draft"}>
                    <Draft
                      episode={selected}
                      save={save}
                      busy={busy}
                      canResearch={snapshot.tools.includes("tiktok.series")}
                    />
                  </div>
                  <div hidden={view !== "production"} className="space-y-10">
                    <Production episode={selected} save={save} />
                    <Assets episode={selected} save={save} />
                  </div>
                  <div hidden={view !== "results"} className="space-y-10">
                    <SeriesResults episodes={all.filter((item) => seriesKey(item.series) === seriesKey(selected.series))} />
                    <Results episode={selected} save={save} />
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          {snapshot.tools.length > 0 && (
            <Fold title="Strumenti disponibili in chat">
              <ul className="text-sm leading-6">{snapshot.tools.map((id) => <li key={id}><code className="font-mono text-[13px]">{id}</code></li>)}</ul>
            </Fold>
          )}
        </fieldset>
      )}
    </MicrofrontendFrame>
  );
}

function Draft({ episode, save, busy, canResearch }: EditorProps & { busy: string; canResearch: boolean }) {
  const episodeId = episode.id;

  return (
    <div className="space-y-10">
      {episode.hooks.length > 0 && (
        <fieldset className="min-w-0">
          <legend className="text-[17px] leading-6 font-semibold tracking-[-0.015em]">Scegli l’apertura</legend>
          <div className="mt-1 divide-y">
            {episode.hooks.map((hook) => (
              <label key={hook} className="flex cursor-pointer items-start gap-3 py-3 text-[15px] leading-6 has-checked:font-medium">
                <input
                  type="radio"
                  className="mt-1 size-4 shrink-0 accent-primary"
                  name={episodeId}
                  checked={episode.selectedHook === hook}
                  onChange={() => void save({ action: "select_hook", episodeId, hook })}
                />
                {hook}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <form className="space-y-5" onSubmit={onForm(save, ({ title, research, script, hooks }) => ({
        action: "edit",
        episodeId,
        title,
        research,
        episodeScript: script,
        hooks: hooks.split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
      }))}>
        <label className={fieldStyle}>Titolo dell’episodio<Input name="title" required defaultValue={episode.title} maxLength={160} /></label>
        <label className={fieldStyle}>Copione<Textarea name="script" rows={10} defaultValue={episode.script} maxLength={30000} placeholder="Scena, azione e voce narrante" /></label>
        <label className={fieldStyle}>Aperture alternative, una per riga<Textarea name="hooks" defaultValue={episode.hooks.join("\n")} placeholder="Scrivi fino a 12 aperture" /></label>
        <label className={fieldStyle}>Note di ricerca e fonti<Textarea name="research" defaultValue={episode.research} maxLength={12000} /></label>
        {seriesKey(episode.series) === "go2match" && canResearch && (
          <Fold title="Cerca riferimenti su TikTok">
            <p className={noteStyle}>La ricerca usa le impostazioni dello strumento installato e può comportare costi. La bozza resta privata.</p>
            <Button size="sm" variant="outline" onClick={() => void save({ action: "research", episodeId })}>
              {busy === "research" ? "Ricerca delle fonti…" : "Avvia ricerca a pagamento su TikTok"}
            </Button>
          </Fold>
        )}
        {episode.briefs.map((brief, index) => (
          <Fold key={brief.at + index} title={`Riferimenti TikTok del ${when(brief.at)}`}>
            <p className="max-w-[65ch] text-[15px] leading-6">{brief.beat}</p>
            <ul className="text-sm leading-7">
              {brief.references.map(({ url, views }, position) => (
                <li key={url + position}>
                  <a className={linkStyle} href={url} target="_blank" rel="noopener noreferrer">Fonte {position + 1}</a>
                  {views != null && `, ${views.toLocaleString("it-IT")} visualizzazioni del video originale`}
                </li>
              ))}
            </ul>
          </Fold>
        ))}
        <Button type="submit">{busy === "edit" ? "Salvataggio…" : "Salva bozza"}</Button>
      </form>
    </div>
  );
}

function Production({ episode, save }: EditorProps) {
  const episodeId = episode.id;

  if (episode.publication) {
    const { hook, recordedAt, url } = episode.publication;

    return (
      <section className="space-y-1">
        <CardTitle>Pubblicato</CardTitle>
        <p className="text-[15px] leading-6">
          <a className={linkStyle} href={url} target="_blank" rel="noopener noreferrer">Apri il post</a>
          <span className="text-muted-foreground">, registrato il {when(recordedAt)}</span>
        </p>
        {hook && <p className={noteStyle}>Apertura usata: {hook}</p>}
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <CardTitle>A che punto sei</CardTitle>
      <Segmented
        label="Fase di produzione"
        value={episode.status}
        options={stages.map((value) => ({ value, label: stageLabels[value] }))}
        onChange={(status) => status !== "published" && void save({ action: "set_status", episodeId, status })}
      />
      <Fold title="Registra un post già pubblicato">
        <form className="max-w-xl space-y-4" onSubmit={onForm(save, ({ reference }) => ({ action: "record_publication", episodeId, reference }))}>
          <label className={fieldStyle}>Link al post
            <Input required type="url" name="reference" placeholder="https://" maxLength={2048} />
            <span className="leading-6 font-normal text-muted-foreground">Si salva solo il link. Da qui non parte nessuna pubblicazione.</span>
          </label>
          <Button type="submit" variant="outline">Registra pubblicazione</Button>
        </form>
      </Fold>
    </section>
  );
}

function Assets({ episode, save }: EditorProps) {
  const episodeId = episode.id;

  return (
    <section className="space-y-3">
      <CardTitle>Materiali e consegne</CardTitle>
      {episode.assets.length > 0 && (
        <ul className="divide-y">
          {episode.assets.map((asset) => (
            <li key={asset.id} className="space-y-1 py-4 first:pt-1">
              <p className="text-[15px] leading-6">
                {asset.kind === "image" ? "Immagine" : "Video"} <code className="font-mono text-[13px]">{asset.reference}</code>
              </p>
              {asset.deliveries.map(({ at, note }, index) => (
                <p key={at + index} className={noteStyle}>{note}, {when(at)}</p>
              ))}
              <Fold title="Registra una consegna">
                <form className="max-w-xl space-y-4" onSubmit={onForm(save, ({ delivery }) => ({
                  action: "record_delivery",
                  episodeId,
                  assetId: asset.id,
                  delivery,
                }))}>
                  <label className={fieldStyle}>Nota di consegna o ricevuta<Input required name="delivery" maxLength={1000} /></label>
                  <Button type="submit" size="sm" variant="outline">Salva nota di consegna</Button>
                </form>
              </Fold>
            </li>
          ))}
        </ul>
      )}
      <Fold title="Aggiungi un materiale">
        <form className="max-w-xl space-y-4" onSubmit={onForm(save, ({ kind, reference }) => ({
          action: "add_asset",
          episodeId,
          assetKind: kind === "image" ? "image" : "video",
          reference,
        }))}>
          <div className="grid gap-4 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <label className={fieldStyle}>Formato
              <Select name="kind"><option value="image">Immagine</option><option value="video">Video</option></Select>
            </label>
            <label className={fieldStyle}>Nome del file, percorso o link<Input required name="reference" maxLength={2048} /></label>
          </div>
          <p className={noteStyle}>Si salva solo il riferimento. Il file resta dov’è.</p>
          <Button type="submit" variant="outline">Aggiungi riferimento</Button>
        </form>
      </Fold>
    </section>
  );
}

function Results({ episode, save }: EditorProps) {
  return (
    <section className="space-y-3">
      <Fold title="Registra i risultati di questo episodio" open={!episode.reports.length}>
        <form className="space-y-5" onSubmit={onForm(save, ({ views, windowHours, ...counts }) => ({
          action: "record_results",
          episodeId: episode.id,
          windowHours: windowHours ? Number(windowHours) : null,
          metrics: {
            views: Number(views),
            ...Object.fromEntries(engagementFields.map((key) => [key, counts[key] ? Number(counts[key]) : null])),
          },
        }))}>
          <p className={noteStyle}>Copia i numeri dal post. Lascia vuoti quelli che non conosci.</p>
          <div className="grid grid-cols-2 items-end gap-4 lg:grid-cols-3">
            <label className={fieldStyle}>Visualizzazioni<Input type="number" min={0} required name="views" /></label>
            <label className={fieldStyle}>Ore dalla pubblicazione<Input type="number" min={1} name="windowHours" /></label>
            {engagementFields.map((key) => (
              <label key={key} className={fieldStyle}>{metricLabels[key]}<Input type="number" name={key} min={0} /></label>
            ))}
          </div>
          <Button type="submit" variant="outline">Registra risultati</Button>
        </form>
      </Fold>
      {episode.reports.length > 0 && (
        <Fold title="Rilevazioni precedenti">
          <ul className="divide-y">
            {episode.reports.map(({ recordedAt, metrics, windowHours, hook }, index) => (
              <li key={recordedAt + index} className="py-3 text-[15px] leading-6 first:pt-0">
                <p>{(["views", ...engagementFields] as const)
                  .filter((key) => metrics[key] != null)
                  .map((key) => metricLabels[key] + " " + metrics[key]?.toLocaleString("it-IT"))
                  .join(", ")}</p>
                <p className={noteStyle}>
                  {when(recordedAt)}, {windowHours ? `dopo ${windowHours} h` : "intervallo sconosciuto"}
                  {hook && ` · ${hook}`}
                </p>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </section>
  );
}

function SeriesResults({ episodes }: { episodes: Episode[] }) {
  const [hours, setHours] = useState("");
  const windows = new Set(episodes.flatMap(({ reports }) => reports.flatMap((item) => item.windowHours ?? [])));
  const comparison = compare(episodes, hours ? Number(hours) : null);
  const { entries, viewDifference } = comparison;

  return (
    <>
      <section className="space-y-1">
        <CardTitle>Prossima prova</CardTitle>
        <p className="max-w-[65ch] text-[15px] leading-6">{nextTest(comparison)}</p>
      </section>
      {entries.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <CardTitle>Confronto tra gli episodi</CardTitle>
            <Select
              className="w-auto max-w-full"
              aria-label="Intervallo di rilevazione"
              value={hours}
              onChange={(event) => setHours(event.target.value)}
            >
              <option value="">Ultima rilevazione</option>
              {[...windows].sort((a, b) => a - b).map((value) => (
                <option key={value} value={value}>Dopo {value} {value === 1 ? "ora" : "ore"}</option>
              ))}
            </Select>
          </div>
          <ul className="divide-y" aria-label="Risultati della serie per episodio">
            {entries.map((item) => (
              <li key={item.episodeId} className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-1 py-3.5">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="text-[15px] leading-6 font-medium">{item.title}</p>
                  {item.hook && <p className="text-sm leading-6 text-muted-foreground">{item.hook}</p>}
                </div>
                <p className="text-sm leading-6 text-muted-foreground">
                  <strong className="text-[15px] font-semibold text-foreground">{item.metrics.views.toLocaleString("it-IT")}</strong> visualizzazioni
                  {item.windowHours && ` in ${item.windowHours} h`}
                  {item.engagementPercent != null && `, ${item.engagementPercent.toLocaleString("it-IT")}% di interazioni`}
                </p>
              </li>
            ))}
          </ul>
          {viewDifference != null && (
            <p className={noteStyle}>
              Tra i primi due episodi {viewDifference === 1 ? "c’è" : "ci sono"} {viewDifference.toLocaleString("it-IT")}{" "}
              {viewDifference === 1 ? "visualizzazione" : "visualizzazioni"} di differenza.
            </p>
          )}
          <p className={noteStyle}>Le interazioni sono Mi piace, commenti, condivisioni e salvataggi in rapporto alle visualizzazioni.</p>
        </section>
      )}
    </>
  );
}
