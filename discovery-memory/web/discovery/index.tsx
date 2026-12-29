"use client";

import {
  Button,
  ConfigurationEditor,
  Empty,
  Input,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import { useState } from "react";
import type { CapabilityManifest } from "@plaios/core";
import type { DiscoveryMicrofrontendData } from "../../src/index.js";

const RESULT_LIMIT = 50;

export default function DiscoveryMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<DiscoveryMicrofrontendData>) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<readonly CapabilityManifest[]>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string>();
  const capabilities = results ?? data?.capabilities ?? [];

  function showAll() {
    setQuery("");
    setResults(undefined);
    setError(undefined);
  }

  async function search() {
    if (!data || searching) return;

    if (!query.trim()) {
      showAll();

      return;
    }

    setSearching(true);
    setError(undefined);

    try {
      setResults(await data.search({ text: query, limit: RESULT_LIMIT }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSearching(false);
    }
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Strumenti dell’agente"
      description="Scrivi una richiesta, in italiano o in inglese, e guarda quali strumenti trova l’agente."
    >
      <div className="space-y-10">
        {data ? (
          <section aria-label="Strumenti" className="min-w-0">
            <form
              role="search"
              className="flex flex-wrap gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void search();
              }}
            >
              <Input
                type="search"
                aria-label="Richiesta di prova"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Ricordami di chiamare Giulia"
                className="flex-1 basis-56"
              />
              <Button type="submit" size="lg" disabled={searching}>{searching ? "Cerco…" : "Cerca"}</Button>
            </form>
            {error ? <Notice tone="error" className="mt-3">Ricerca non riuscita. {error}</Notice> : null}

            <div className="mt-3 flex min-h-9 flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-sm text-muted-foreground">{summary(data, results)}</p>
              {results ? <Button variant="ghost" onClick={showAll}>Mostra tutti</Button> : null}
            </div>

            {capabilities.length ? (
              <ul className="divide-y">
                {capabilities.map((capability) => (
                  <CapabilityRow key={`${capability.id}@${capability.version}`} capability={capability} />
                ))}
              </ul>
            ) : (
              <Empty title={results ? "Nessuno strumento trovato" : "Nessuno strumento registrato"}>
                {results
                  ? "Prova con parole più semplici, per esempio “promemoria” o “luci”."
                  : "Attiva un plugin con azioni e lo troverai qui."}
              </Empty>
            )}
          </section>
        ) : (
          <Notice>Attiva il componente per vedere gli strumenti dell’agente.</Notice>
        )}

        {component.fields?.length ? <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} /> : null}
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function CapabilityRow({ capability }: { capability: CapabilityManifest }) {
  return (
    <li>
      <details className="group py-3">
        <summary className="block rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          <code className="block font-mono text-sm leading-6 font-medium [overflow-wrap:anywhere]">
            {capability.id}
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="ml-1 inline size-4 text-muted-foreground transition-transform group-open:rotate-180"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </code>
          <span className="line-clamp-1 max-w-[90ch] text-sm leading-6 text-muted-foreground group-open:line-clamp-none">
            {capability.description}
          </span>
        </summary>
        <p className="mt-2 max-w-[90ch] text-sm leading-6 text-muted-foreground">
          {capability.tags?.length ? <>Parole chiave: {capability.tags.join(", ")}. </> : null}
          {capability.version ? `Versione ${capability.version}.` : null}
        </p>
      </details>
    </li>
  );
}

function summary({ capabilityCount, versionCount }: DiscoveryMicrofrontendData, results?: readonly CapabilityManifest[]): string {
  if (results) return `${results.length} ${results.length === 1 ? "strumento trovato" : "strumenti trovati"}`;

  const total = `${capabilityCount} ${capabilityCount === 1 ? "strumento" : "strumenti"}`;

  return versionCount > capabilityCount ? `${total}, ${versionCount} versioni` : total;
}
