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

import type { CodexProviderData } from "../types.js";

const COLUMNS = "grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]";

const SANDBOX: Record<string, string> = {
  "read-only": "Solo lettura",
  "workspace-write": "Scrive nella sua cartella",
  "danger-full-access": "Accesso completo",
};

const APPROVALS: Record<string, string> = {
  never: "Non le chiede",
  "on-request": "Quando servono",
  "on-failure": "Dopo un errore",
  untrusted: "Per i comandi non fidati",
};

const WEB_SEARCH: Record<string, string> = {
  disabled: "Disattivata",
  cached: "Solo pagine già salvate",
  live: "In tempo reale",
};

export default function CodexAIMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<CodexProviderData>) {
  const { title, text } = describe(data);

  return (
    <MicrofrontendFrame
      component={component}
      title="Codex"
      description="PLAIOS ragiona con i modelli OpenAI, usando il tuo accesso a Codex o una chiave API."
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
                { label: "Accesso", value: data.credentialMode === "api-key" ? "Chiave API" : "Codex sul server" },
                { label: "Ragionamento", value: data.modelReasoningEffort ?? "Scelto dal modello" },
                { label: "Processo", value: data.persistentProcess ? "Sempre pronto" : "Uno per richiesta" },
                { label: "Cartella", value: <code className="font-mono text-[13px] font-normal">{data.workingDirectory}</code> },
              ]}
            />
          ) : null}
        </section>
        {data ? (
          <section className={COLUMNS}>
            <div className="space-y-1">
              <CardTitle>Cosa può fare Codex</CardTitle>
              <CardDescription>Questi limiti valgono per Codex. Gli strumenti di PLAIOS seguono le tue approvazioni.</CardDescription>
            </div>
            <Facts
              items={[
                { label: "File", value: SANDBOX[data.sandboxMode] ?? data.sandboxMode },
                { label: "Approvazioni", value: APPROVALS[data.approvalPolicy] ?? data.approvalPolicy },
                { label: "Rete", value: data.networkAccessEnabled ? "Consentita" : "Bloccata" },
                { label: "Ricerca sul web", value: WEB_SEARCH[data.webSearchMode] ?? data.webSearchMode },
              ]}
            />
          </section>
        ) : null}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

/** The page knows which login is used, not whether it still works. */
function describe(data?: CodexProviderData) {
  if (!data) {
    return {
      title: "Non attivo",
      text: "Accedi a Codex sul server, con l’utente che avvia PLAIOS, oppure incolla qui sotto una chiave API. Poi attiva il plugin.",
    };
  }

  return {
    title: "Attivo",
    text: data.credentialMode === "api-key"
      ? "Usa la tua chiave API OpenAI. Se le risposte non arrivano, controlla che sia ancora valida."
      : "Usa l’accesso a Codex del server. Se le risposte non arrivano, apri codex sul server e accedi di nuovo.",
  };
}
