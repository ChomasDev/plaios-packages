"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  InstanceSummary,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";
import type { ListsDashboard } from "../../src/index.js";

export default function ListsPage({ component, data, onSaveConfig }: MicrofrontendProps<ListsDashboard>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Liste personali"
      description="Consulta le tue liste. Per aggiungere, spuntare o riaprire una voce, scrivi in chat."
    >
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section aria-label="Le tue liste" className="min-w-0 space-y-4">
          {!data?.ownerConfigured ? (
            <p role="status">Configura il proprietario di PLAIOS per vedere le sue liste qui.</p>
          ) : !data.lists.length ? (
            <p role="status">Non hai ancora liste. Creane una in chat.</p>
          ) : data.lists.map(({ listName, open, completed }) => (
            <Card key={listName}>
              <CardHeader>
                <CardTitle className="break-words">{listName}</CardTitle>
                <CardDescription>{open.length} da fare · {completed.length} completate</CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="divide-y text-sm">
                  {open.map((item) => (
                    <li key={item} className="break-words py-2">
                      <span className="sr-only">Da fare </span>
                      <span aria-hidden="true" className="mr-3">○</span>{item}
                    </li>
                  ))}
                  {completed.map((item) => (
                    <li key={item} className="break-words py-2 text-muted-foreground">
                      <span className="sr-only">Completata </span>
                      <span aria-hidden="true" className="mr-3">✓</span><s>{item}</s>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </section>
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Prova in chat</CardTitle>
              <CardDescription>Ogni utente gestisce le proprie liste.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y text-sm">
                <li className="pb-3">Aggiungi pane, latte e mele alla lista della spesa.</li>
                <li className="py-3">Ho preso il latte, spuntalo.</li>
                <li className="pt-3">Cosa mi manca da comprare?</li>
              </ul>
            </CardContent>
          </Card>
          <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
          <InstanceSummary component={component} />
        </div>
      </div>
    </MicrofrontendFrame>
  );
}
