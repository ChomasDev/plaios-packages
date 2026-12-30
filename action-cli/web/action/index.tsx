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

interface CliData {
  cwd: string;
  mode: "full" | "read-only" | "allowlist";
  allowedCommands: string[];
  timeoutMs: number;
  maxOutputBytes: number;
  shell: boolean;
  secretEnvironmentForwarded: boolean;
}

const MODES: Record<CliData["mode"], { title: string; text: string; dot: string }> = {
  full: {
    title: "Qualsiasi comando",
    text: "Quelli che leggono soltanto partono da soli. Per gli altri PLAIOS ti mostra il comando e aspetta il tuo sì, se il plugin Approvazioni è attivo.",
    dot: "bg-warning",
  },
  "read-only": {
    title: "Solo lettura",
    text: "PLAIOS può guardare file, pacchetti e processi in qualsiasi cartella, senza cambiare nulla. I file con chiavi e password restano chiusi.",
    dot: "bg-success",
  },
  allowlist: {
    title: "Solo i comandi consentiti",
    text: "PLAIOS usa i comandi della lista, solo dentro la cartella di lavoro.",
    dot: "bg-success",
  },
};

const INACTIVE = {
  title: "Non attivo",
  text: "Attiva il plugin per far eseguire comandi a PLAIOS. All’inizio può usare solo quelli della lista consentita.",
  dot: "bg-input",
};

export default function CliAction({ component, data, onSaveConfig }: MicrofrontendProps<CliData>) {
  const { title, text, dot } = data ? MODES[data.mode] : INACTIVE;

  return (
    <MicrofrontendFrame
      component={component}
      title="Comandi sul server"
      description="PLAIOS esegue comandi sul server entro i limiti che scegli."
    >
      <div className="space-y-10">
        <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dot}`} />
              {title}
            </CardTitle>
            <CardDescription>{text}</CardDescription>
          </div>
          {data ? (
            <Facts
              items={[
                ...(data.allowedCommands.length ? [{
                  label: "Comandi",
                  value: <code className="font-mono text-[13px] font-normal">{data.allowedCommands.join(", ")}</code>,
                }] : []),
                { label: "Cartella", value: <code className="font-mono text-[13px] font-normal">{data.cwd}</code> },
                { label: "Tempo massimo", value: `${(data.timeoutMs / 1_000).toLocaleString("it-IT")} secondi` },
                { label: "Testo restituito", value: `Fino a ${Math.round(data.maxOutputBytes / 1_024)} KB` },
                { label: "Chiavi e password", value: data.secretEnvironmentForwarded ? "Passate ai comandi" : "Mai passate ai comandi" },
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
