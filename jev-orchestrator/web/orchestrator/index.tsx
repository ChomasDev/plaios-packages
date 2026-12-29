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

export default function JevOrhcestatorOrchestratorMicrofrontend({ component, onSaveConfig }: MicrofrontendProps) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Orchestratore Jev"
      description="Per ogni messaggio sceglie gli strumenti da usare e dove mandare la risposta."
    >
      <div className="space-y-10">
        <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-1">
            <CardTitle>Come sceglie</CardTitle>
            <CardDescription>Prima guarda i comandi che gli hai insegnato, poi chiede ai modelli.</CardDescription>
          </div>
          <Facts
            items={[
              { label: "Primo a rispondere", value: "Modello rapido" },
              { label: "Se manca o non risponde", value: "Modello principale" },
              { label: "Che ore sono, che giorno è", value: "Risposta immediata, senza modelli" },
            ]}
          />
        </section>
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}
