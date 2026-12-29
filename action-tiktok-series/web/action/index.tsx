"use client";

import {
  CardDescription,
  CardTitle,
  ConfigurationEditor,
  Facts,
  InstanceSummary,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

interface SeriesData {
  configured: boolean;
  provider: string;
  queries: string[];
  videosPerQuery: number;
  startDate: string;
  everyDays: number;
}

export default function TikTokSeriesAction({ component, data, onSaveConfig }: MicrofrontendProps<SeriesData>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Serie TikTok"
      description="PLAIOS cerca i TikTok più visti della settimana e prepara la traccia del prossimo episodio di go2match."
    >
      <div className="space-y-10">
        <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${data?.configured ? "bg-success" : "bg-input"}`} />
              {data?.configured ? "Configurata" : "Manca il token Apify"}
            </CardTitle>
            <CardDescription>
              {data?.configured
                ? "In chat scrivi “Scrivi lo script TikTok di oggi della serie go2match”, oppure crea un’automazione che lo faccia da sola."
                : "Crea un token nel tuo account Apify e incollalo qui sotto. PLAIOS lo usa solo per leggere i video di TikTok."}
            </CardDescription>
          </div>
          {data ? (
            <Facts
              items={[
                { label: "Ricerche", value: data.queries.join(", ") || "Nessuna" },
                { label: "Video per ricerca", value: data.videosPerQuery },
                { label: "Primo episodio", value: localDate(data.startDate) },
                { label: "Nuovo episodio", value: data.everyDays === 1 ? "Ogni giorno" : `Ogni ${data.everyDays} giorni` },
                { label: "Fonte", value: data.provider },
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

function localDate(value: string): string {
  const date = new Date(`${value}T00:00:00`);

  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("it-IT", { dateStyle: "long" });
}
