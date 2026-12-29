"use client";

import { ConfigurationEditor, InstanceSummary, MicrofrontendFrame, type MicrofrontendProps } from "@plaios/microfrontend";

import { Connection } from "../connection.js";
import { localTime, seconds, type TelegramStatus } from "../types.js";

export default function TelegramInputMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<TelegramStatus>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Messaggi da Telegram"
      description="Testi, foto e vocali che mandi al bot arrivano a PLAIOS, uno alla volta e in ordine."
    >
      <div className="space-y-10">
        <Connection
          data={data}
          facts={data ? [
            { label: "Ricevuti dall’avvio", value: data.receivedCount },
            { label: "In coda", value: data.waiting },
            { label: "Ultimo controllo", value: localTime(data.lastPolledAt) },
            {
              label: "Testi ravvicinati",
              value: data.inputDebounceMs
                ? `Uniti dopo ${seconds(data.inputDebounceMs)} di pausa`
                : "Una richiesta ciascuno",
            },
          ] : []}
        />
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}
