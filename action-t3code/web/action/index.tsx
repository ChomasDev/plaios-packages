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
  Empty,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

import type { T3Dashboard } from "../../src/index.js";

export default function T3CodeAction({ component, data, onSaveConfig }: MicrofrontendProps<T3Dashboard>) {
  const { title, text } = describe(data);

  return (
    <MicrofrontendFrame
      component={component}
      title="T3 Code"
      description="PLAIOS avvia agenti di programmazione e apre progetti sul tuo Mac, attraverso Tailscale."
    >
      <div className="space-y-10">
        <section className="space-y-1">
          <CardTitle className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${data?.reachable ? "bg-success" : data ? "bg-destructive" : "bg-input"}`}
            />
            {title}
          </CardTitle>
          <CardDescription className="max-w-[65ch]">{text}</CardDescription>
          {data?.url ? <p className="font-mono text-[13px] leading-6 text-muted-foreground [overflow-wrap:anywhere]">{data.url}</p> : null}
        </section>
        {data?.reachable ? <Projects data={data} /> : null}
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function describe(data?: T3Dashboard) {
  if (!data) {
    return {
      title: "Non attivo",
      text: "In T3 Code attiva Tailscale Serve e crea un token per PLAIOS, poi inserisci qui sotto l’indirizzo e il token.",
    };
  }

  if (!data.reachable) {
    return {
      title: "Mac non raggiungibile",
      text: "Controlla che il Mac sia acceso, che T3 Code sia aperto e che Tailscale sia collegato. Verifica anche che il token non sia scaduto.",
    };
  }

  return { title: "Collegato", text: "In chat puoi chiedere “Apri il progetto…” oppure far partire un agente su un progetto." };
}

function Projects({ data }: { data: T3Dashboard }) {
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string }>();

  async function open(id: string): Promise<void> {
    setBusy(id);
    setMessage(undefined);

    try {
      setMessage({ tone: "info", text: await data.actions.open(id) });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Progetti</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {message ? <Notice tone={message.tone} role={message.tone === "error" ? "alert" : "status"}>{message.text}</Notice> : null}
        {data.projects.length ? (
          <ul className="divide-y">
            {data.projects.map((project) => (
              <li key={project.id} className="flex items-center justify-between gap-6 py-3">
                <div className="min-w-0">
                  <p className="text-[15px] font-medium [overflow-wrap:anywhere]">{project.title}</p>
                  <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{project.workspaceRoot}</p>
                </div>
                <Button size="sm" variant="outline" disabled={busy !== undefined} onClick={() => void open(project.id)}>
                  {busy === project.id ? "Apertura…" : "Apri sul Mac"}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="Nessun progetto" className="py-0">Aggiungi un progetto in T3 Code, oppure chiedi a PLAIOS di clonare un repository.</Empty>
        )}
      </CardContent>
    </Card>
  );
}
