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

interface Settings {
  outboxDirectory: string;
  inlineBytes: number;
  timeoutMs: number;
}

export default function TelegramMediaPage({ component, data, onSaveConfig }: MicrofrontendProps<Settings>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Allegati su Telegram"
      description="Chiedi un file nella tua chat privata con il bot e PLAIOS te lo manda."
    >
      <div className="space-y-10">
        <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${data ? "bg-success" : "bg-input"}`} />
              {data ? "Configurato" : "Non attivo"}
            </CardTitle>
            <CardDescription>
              {data
                ? "Prova a scrivere al bot “Mandami la lista della spesa in un file di testo”."
                : "Usa lo stesso token e lo stesso ID chat dell’ingresso Telegram. Se sono già nelle variabili d’ambiente, basta attivare il plugin."}
            </CardDescription>
          </div>
          {data ? (
            <Facts
              items={[
                { label: "Testi scritti al momento", value: `TXT, MD o CSV fino a ${data.inlineBytes / 1_024} KB` },
                { label: "Foto pronte", value: "JPEG o PNG fino a 10 MB" },
                { label: "Video e documenti pronti", value: "MP4, PDF, TXT, MD o CSV fino a 50 MB" },
                {
                  label: "Cartella dei file pronti",
                  value: <code className="font-mono text-[13px] font-normal">{data.outboxDirectory}/</code>,
                },
                { label: "Tempo massimo", value: `${(data.timeoutMs / 1_000).toLocaleString("it-IT")} secondi` },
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
