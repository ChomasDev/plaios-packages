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

import type { ClaudeCodeProviderData } from "../types.js";

const COLUMNS = "grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]";

export default function ClaudeCodeAIMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<ClaudeCodeProviderData>) {
  const { title, text } = describe(data);

  return (
    <MicrofrontendFrame
      component={component}
      title="Claude Code"
      description="PLAIOS ragiona con Claude, usando il tuo accesso a Claude Code o una chiave API Anthropic."
    >
      <div className="space-y-10">
        <section className={COLUMNS}>
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${data ? "bg-success" : "bg-input"}`} />
              {title}
            </CardTitle>
            <CardDescription>{text}</CardDescription>
          </div>
          {data ? (
            <Facts
              items={[
                { label: "Modello", value: data.model },
                { label: "Accesso", value: data.credentialMode === "api-key" ? "Chiave API" : "Claude Code sul server" },
                { label: "Ragionamento", value: data.effort === "model default" ? "Scelto dal modello" : data.effort },
                { label: "Cartella", value: <code className="font-mono text-[13px] font-normal">{data.workingDirectory}</code> },
              ]}
            />
          ) : null}
        </section>
        <section className={COLUMNS}>
          <div className="space-y-1">
            <CardTitle>Cosa vede Claude</CardTitle>
            <CardDescription>Solo la richiesta e gli strumenti di PLAIOS.</CardDescription>
          </div>
          <Facts
            items={[
              { label: "Strumenti di Claude Code", value: "Disattivati" },
              { label: "Impostazioni personali e MCP", value: "Non caricati" },
              { label: "Sessioni su disco", value: "Non salvate" },
            ]}
          />
        </section>
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

/** The page knows which login is used, not whether it still works. */
function describe(data?: ClaudeCodeProviderData) {
  if (!data) {
    return {
      title: "Non attivo",
      text: "Apri claude una volta sul server, con l’utente che avvia PLAIOS, oppure incolla qui sotto una chiave API. Poi attiva il plugin.",
    };
  }

  return {
    title: "Attivo",
    text: data.credentialMode === "api-key"
      ? "Usa la tua chiave API Anthropic. Se le risposte non arrivano, controlla che sia ancora valida."
      : "Usa l’accesso a Claude Code del server. Se le risposte non arrivano, apri claude sul server e accedi di nuovo.",
  };
}
