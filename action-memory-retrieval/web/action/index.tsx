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

interface MemoryActionData {
  defaultLimit: number;
  maxLimit: number;
  durableKinds: string[];
}

const KINDS: Record<string, string> = { semantic: "fatti", episodic: "episodi", procedural: "procedure" };

export default function MemoryAction({ component, data, onSaveConfig }: MicrofrontendProps<MemoryActionData>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Ricerca nei ricordi"
      description="Mentre risponde, PLAIOS può cercare ancora nella memoria se non ha abbastanza informazioni."
    >
      <div className="space-y-10">
        <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${data ? "bg-success" : "bg-input"}`} />
              {data ? "Collegata alla memoria" : "Non attiva"}
            </CardTitle>
            <CardDescription>
              {data ? "In chat prova con “Cosa ti ho detto di…?”." : "Attiva prima un plugin di memoria, poi questo."}
            </CardDescription>
          </div>
          {data ? (
            <Facts
              items={[
                { label: "Cerca tra", value: data.durableKinds.map((kind) => KINDS[kind] ?? kind).join(", ") },
                { label: "Ricordi per ricerca", value: `${data.defaultLimit}, al massimo ${data.maxLimit}` },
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
