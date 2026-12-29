"use client";

import { useState } from "react";
import {
  Button,
  CardDescription,
  CardTitle,
  ConfigurationEditor,
  Facts,
  InstanceSummary,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

interface ApiData {
  listening?: boolean;
  address?: { address: string; family: string; port: number } | string | null;
  hostname?: string;
  configuredPort?: number;
  authRequired?: boolean;
  openClawCompatibility?: boolean;
  models?: string[];
  endpoints?: string[];
  transports?: string[];
}

const COLUMNS = "grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]";
const TRANSPORTS: Record<string, string> = { http: "HTTP", sse: "SSE", websocket: "WebSocket" };

export default function OpenRouterApiMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<ApiData>) {
  const { title, text } = describe(data);

  return (
    <MicrofrontendFrame
      component={component}
      title="API compatibile OpenAI"
      description="Usa PLAIOS da qualsiasi app che parla con OpenAI o OpenRouter, e dai client OpenClaw."
    >
      <div className="space-y-10">
        <section className={COLUMNS}>
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${data?.listening ? "bg-success" : data ? "bg-warning" : "bg-input"}`}
              />
              {title}
            </CardTitle>
            <CardDescription>{text}</CardDescription>
          </div>
          {data ? (
            <Facts
              items={[
                { label: "Indirizzo", value: <CopyableAddress value={baseUrl(data)} /> },
                { label: "Accesso", value: data.authRequired ? "Con chiave API" : "Libero, solo come ospite" },
                { label: "Modelli", value: data.models?.join(", ") || "Nessuno" },
                { label: "Risposte", value: data.transports?.map((name) => TRANSPORTS[name] ?? name).join(", ") || "HTTP" },
                { label: "Client OpenClaw", value: data.openClawCompatibility ? "Accettati" : "Non accettati" },
              ]}
            />
          ) : null}
        </section>
        {data?.endpoints?.length ? (
          <section className={COLUMNS}>
            <CardTitle>Percorsi disponibili</CardTitle>
            <ul className="divide-y">
              {data.endpoints.map((endpoint) => (
                <li key={endpoint} className="py-2.5 font-mono text-[13px] first:pt-0 [overflow-wrap:anywhere]">{endpoint}</li>
              ))}
            </ul>
          </section>
        ) : null}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function describe(data?: ApiData) {
  if (!data) return { title: "Non attiva", text: "Attiva il plugin, poi usa l’indirizzo che compare qui nella tua app." };

  if (!data.listening) {
    return { title: "In attesa", text: "Il server non è ancora partito. Se continua, controlla che la porta sia libera." };
  }

  return {
    title: "In ascolto",
    text: data.authRequired
      ? "Nella tua app imposta questo indirizzo come URL di base e la tua chiave API."
      : "Per ora ogni richiesta è un ospite senza strumenti. Per usare PLAIOS come te, imposta qui sotto una chiave API e il tuo ID utente.",
  };
}

function baseUrl({ address, hostname, configuredPort }: ApiData): string {
  const port = typeof address === "object" && address ? address.port : configuredPort;

  return `http://${hostname ?? "127.0.0.1"}:${port ?? 3000}/v1`;
}

function CopyableAddress({ value }: { value: string }) {
  const [isCopied, setIsCopied] = useState(false);

  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
      <code className="font-mono text-[13px]">{value}</code>
      <Button
        variant="ghost"
        size="sm"
        className="-my-1.5 -mr-3"
        aria-label="Copia indirizzo"
        onClick={() => void navigator.clipboard.writeText(value).then(() => setIsCopied(true))}
      >
        {isCopied ? "Copiato" : "Copia"}
      </Button>
    </span>
  );
}
