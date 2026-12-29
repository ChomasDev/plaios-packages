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

interface OrchestratorData {
  modelProvider: string;
  model: string;
  minCapabilities: number;
  maxCapabilities: number;
  fastPath: boolean;
  instructionsMode: "default" | "custom";
}

export default function OrchestratorMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<OrchestratorData>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Orchestratore predefinito"
      description="Per ogni messaggio sceglie gli strumenti da usare, dove mandare la risposta e cosa ricordare."
    >
      <div className="space-y-10">
        <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2.5">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${data ? "bg-success" : "bg-input"}`} />
              {data ? "Attivo" : "Non attivo"}
            </CardTitle>
            <CardDescription>{describe(data)}</CardDescription>
          </div>
          {data ? (
            <Facts
              items={[
                { label: "Modello", value: `${data.model}, ${data.modelProvider}` },
                { label: "Strumenti per messaggio", value: `Da ${data.minCapabilities} a ${data.maxCapabilities}` },
                { label: "Istruzioni", value: data.instructionsMode === "custom" ? "Scritte da te" : "Predefinite" },
                { label: "Ricordi proposti", value: "Fino a 3 per messaggio" },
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

function describe(data?: OrchestratorData): string {
  if (!data) return "Serve un modello attivo e il catalogo degli strumenti.";

  return data.fastPath
    ? "Percorso rapido attivo: con una sola uscita sceglie gli strumenti senza chiedere al modello."
    : "Chiede al modello prima di ogni risposta. Con il percorso rapido salta questo passaggio quando c’è una sola uscita.";
}
