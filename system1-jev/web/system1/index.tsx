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

export default function JevSystem1Microfrontend({ component, onSaveConfig }: MicrofrontendProps) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Jev, modello rapido"
      description="Risponde alle domande brevi che i plugin si fanno di continuo, così il modello principale lavora solo quando serve."
    >
      <div className="space-y-10">
        <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-1">
            <CardTitle>Serve una chiave TypeSafe</CardTitle>
            <CardDescription>Incollala qui sotto. Se manca o Jev non risponde, le domande passano al modello principale.</CardDescription>
          </div>
          <Facts
            items={[
              { label: "Chi lo usa", value: "Orchestratore e strumenti Jev" },
              { label: "Cosa risponde", value: "Sì o no, una scelta, un punteggio" },
            ]}
          />
        </section>
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}
