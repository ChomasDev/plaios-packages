"use client";

import { InstanceSummary, MicrofrontendFrame, Notice, type MicrofrontendProps } from "@plaios/microfrontend";

import { EchoConnection, useVoiceEchoStatus, type VoiceEchoData } from "../voice-echo-page.js";

/** Input and output share one instance, built from the input's settings. */
export default function VoiceEchoOutputMicrofrontend({ component, data }: MicrofrontendProps<VoiceEchoData>) {
  const status = useVoiceEchoStatus(data);

  return (
    <MicrofrontendFrame
      component={component}
      title="Annunci su Voice Echo"
      description="PLAIOS legge i messaggi ad alta voce sull’Echo. Li sente chiunque sia nella stanza."
    >
      <div className="space-y-10">
        <EchoConnection status={status} isRunning={Boolean(data)} />
        <Notice>Indirizzo, voce e permessi si impostano nella pagina Voice Echo dell’ingresso.</Notice>
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

export const openui = [];
