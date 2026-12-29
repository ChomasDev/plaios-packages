"use client";

import {
  CardDescription,
  CardTitle,
  ConfigurationEditor,
  Facts,
  InstanceSummary,
  MicrofrontendFrame,
  type MicrofrontendProps,
  type OpenUIComponentModule,
} from "@plaios/microfrontend";

import { WEB_SOURCES } from "../../src/ui-components.js";
import { WebSources, type SearchBridge } from "./chat/web-sources.js";

/** Renderers for the chat components the capability declares in uiComponents(). */
export const openui: OpenUIComponentModule<SearchBridge, { searchId?: string }>[] = [{ ...WEB_SOURCES, component: WebSources }];

interface SearchData {
  configured: boolean;
  provider: string;
  maxResults: number;
  recencyFilters: string[];
}

const PERIODS: Record<string, string> = { hour: "ora", day: "giorno", week: "settimana", month: "mese", year: "anno" };

export default function SearchAction({ component, data, onSaveConfig }: MicrofrontendProps<SearchData>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Ricerca sul web"
      description="PLAIOS cerca notizie e informazioni aggiornate con Perplexity e ti mostra le fonti."
    >
      <div className="space-y-10">
        <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${data?.configured ? "bg-success" : "bg-input"}`} />
              {data?.configured ? "Configurata" : "Manca la chiave API"}
            </CardTitle>
            <CardDescription>
              {data?.configured
                ? "In chat chiedi qualcosa di recente, per esempio “Cosa è successo oggi in Italia?”."
                : "Crea una chiave nel tuo account Perplexity e incollala qui sotto."}
            </CardDescription>
          </div>
          {data ? (
            <Facts
              items={[
                { label: "Servizio", value: data.provider },
                { label: "Fonti per ricerca", value: `Fino a ${data.maxResults}` },
                { label: "Filtri di tempo", value: data.recencyFilters.map((name) => PERIODS[name] ?? name).join(", ") },
              ]}
            />
          ) : null}
        </section>
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}
