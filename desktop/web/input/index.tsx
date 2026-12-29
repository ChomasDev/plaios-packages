"use client";

import { useState } from "react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

interface DesktopData {
  listening?: boolean;
  url?: string;
  token?: string;
  tokenGenerated?: boolean;
  pairLink?: string;
  devices?: Array<{ device: string; connectedAt: string }>;
}

export default function DesktopMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<DesktopData>) {
  const devices = data?.devices ?? [];
  const { title, text } = describe(data);

  return (
    <MicrofrontendFrame
      component={component}
      title="PLAIOS Desktop"
      description="Parla o scrivi a PLAIOS dal Mac e lascia che esegua comandi, sempre dopo la tua approvazione."
    >
      <div className="space-y-10">
        <section className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-5">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className={`size-2 shrink-0 rounded-full ${devices.length ? "bg-success" : data?.listening ? "bg-warning" : "bg-input"}`}
                />
                {title}
              </CardTitle>
              <CardDescription>{text}</CardDescription>
            </div>
            {data?.pairLink ? (
              <Button
                variant={devices.length ? "outline" : "default"}
                onClick={() => { if (data.pairLink) window.location.href = data.pairLink; }}
              >
                Abbina questo Mac
              </Button>
            ) : null}
          </div>
          {data ? (
            <div className="space-y-3">
              <div className="divide-y">
                <CopyRow label="Indirizzo" value={data.url} />
                <CopyRow label="Token" value={data.token} isHidden />
              </div>
              {data.tokenGenerated ? (
                <Notice tone="warning">Il token cambia a ogni riavvio. Impostane uno fisso qui sotto per restare abbinato.</Notice>
              ) : null}
            </div>
          ) : null}
        </section>
        {devices.length ? (
          <Card>
            <CardHeader>
              <CardTitle>Mac collegati</CardTitle>
              <CardDescription>I comandi partono sul Mac che li ha chiesti, oppure sull’ultimo usato.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {devices.map((device) => (
                  <li key={device.device + device.connectedAt} className="flex flex-wrap items-baseline justify-between gap-x-6 py-3">
                    <span className="text-[15px] font-medium">{device.device}</span>
                    <span className="text-sm text-muted-foreground">
                      Dalle {new Date(device.connectedAt).toLocaleTimeString("it-IT", { timeStyle: "short" })}
                    </span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function describe(data?: DesktopData) {
  const count = data?.devices?.length ?? 0;

  if (count) {
    return {
      title: count === 1 ? "Un Mac collegato" : `${count} Mac collegati`,
      text: "Per aggiungerne un altro, apri questa pagina su quel Mac.",
    };
  }

  if (data?.listening) {
    return {
      title: "In attesa di un Mac",
      text: "Installa l’app PLAIOS Desktop, poi abbina il Mac con un clic o incolla indirizzo e token nell’app.",
    };
  }

  return {
    title: "Non attivo",
    text: "Attiva il plugin per ottenere l’indirizzo e il token da usare nell’app PLAIOS Desktop.",
  };
}

function CopyRow({ label, value, isHidden }: { label: string; value?: string; isHidden?: boolean }) {
  const [isCopied, setIsCopied] = useState(false);

  function copy() {
    if (value) void navigator.clipboard.writeText(value).then(() => setIsCopied(true));
  }

  return (
    <div className="flex items-center gap-4 py-2 first:pt-0">
      <span className="w-20 shrink-0 text-sm text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 truncate font-mono text-[13px]">{value && isHidden ? "•".repeat(16) : value ?? "Non disponibile"}</code>
      <Button variant="ghost" size="sm" aria-label={`Copia ${label.toLowerCase()}`} onClick={copy} disabled={!value}>
        {isCopied ? "Copiato" : "Copia"}
      </Button>
    </div>
  );
}

export const openui = [];
