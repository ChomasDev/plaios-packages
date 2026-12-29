import type { MicrofrontendProps } from "@plaios/microfrontend";
import { useCallback, useEffect, useState, type ReactNode, type UIEvent } from "react";

import type { StoredSearch } from "../../../src/search-store.js";

export interface SearchBridge { queries?: { search(id: string): Promise<StoredSearch | null> } }

type Load = { state: "loading" } | { state: "ready"; search: StoredSearch } | { state: "missing" } | { state: "error"; message: string };

/** The sources of one search in a sideways row; the model passes only the search id. */
export function WebSources({ data, args }: MicrofrontendProps<SearchBridge> & { args: { searchId?: string } }) {
  const load = useStoredSearch(args.searchId, data?.queries?.search);
  if (load.state === "loading") return <SourcesSkeleton />;
  if (load.state === "missing") return <p className="ws-note">Queste fonti non sono più disponibili.</p>;
  if (load.state === "error") return <p className="ws-note">Non riesco a caricare le fonti: {load.message}</p>;
  const { search } = load;
  return <section className="ws-root" aria-label={`Fonti per ${search.query}`}>
    <header className="mb-3 flex items-baseline gap-3 text-sm text-muted-foreground">
      <span className="min-w-0 truncate">{search.query}</span>
      <span className="shrink-0">{search.results.length} {search.results.length === 1 ? "fonte" : "fonti"}</span>
    </header>
    <SourceRow>
      {search.results.map((result, index) => <Source key={result.url} result={result} index={index} />)}
    </SourceRow>
  </section>;
}

/** Scrolls sideways; `has-before` / `has-after` fade the edges that still hide sources. */
function SourceRow({ children }: { children: ReactNode }) {
  const [edges, setEdges] = useState({ before: false, after: false });
  const measure = useCallback((row: HTMLElement | null) => {
    if (!row) return;
    const before = row.scrollLeft > 4;
    const after = row.scrollLeft + row.clientWidth < row.scrollWidth - 4;
    setEdges((previous) => previous.before === before && previous.after === after ? previous : { before, after });
  }, []);
  return <ol
    ref={measure}
    onScroll={(event: UIEvent<HTMLOListElement>) => measure(event.currentTarget)}
    className={`ws-row${edges.before ? " has-before" : ""}${edges.after ? " has-after" : ""}`}
  >{children}</ol>;
}

function Source({ result, index }: { result: StoredSearch["results"][number]; index: number }) {
  const host = hostOf(result.url);
  return <li className="ws-source" style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}>
    <a href={result.url} target="_blank" rel="noreferrer noopener" className="group flex h-full flex-col gap-1.5 rounded-lg outline-offset-4">
      <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
        <Favicon host={host} />
        <span className="min-w-0 truncate">{host}</span>
      </span>
      <span className="line-clamp-2 text-[15px] leading-snug font-medium text-foreground underline-offset-4 group-hover:underline">{result.title}</span>
      <span className="line-clamp-3 text-sm leading-normal text-muted-foreground">{result.snippet}</span>
      {result.date ? <span className="text-[13px] text-muted-foreground">{formatDate(result.date)}</span> : null}
    </a>
  </li>;
}

/** The site's own icon, or its first letter when it has none. */
function Favicon({ host }: { host: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !host) return <span className="ws-favicon">{host.charAt(0).toUpperCase() || "?"}</span>;
  return <img src={`https://${host}/favicon.ico`} alt="" width={16} height={16} loading="lazy" className="ws-favicon" onError={() => setFailed(true)} />;
}

function SourcesSkeleton() {
  return <ol className="ws-row" aria-label="Caricamento delle fonti">
    {[0, 1, 2].map((index) => <li key={index} className="ws-source ws-skeleton" />)}
  </ol>;
}

function useStoredSearch(searchId: string | undefined, search: ((id: string) => Promise<StoredSearch | null>) | undefined): Load {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const ready = Boolean(search);
  useEffect(() => {
    if (!searchId) return setLoad({ state: "missing" });
    if (!search) return;
    let alive = true;
    search(searchId).then(
      (found) => { if (alive) setLoad(found ? { state: "ready", search: found } : { state: "missing" }); },
      (error: unknown) => { if (alive) setLoad({ state: "error", message: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { alive = false; };
    // The bridge recreates `search` on every data refresh; one load per id is enough.
  }, [searchId, ready]);
  return load;
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("it-IT", { day: "numeric", month: "short", year: "numeric" });
}
