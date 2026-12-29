"use client";

import { ConfigurationEditor, InstanceSummary, MicrofrontendFrame, type MicrofrontendProps } from "@plaios/microfrontend";

import { Connection } from "../connection.js";
import { localTime, seconds, type TelegramStatus } from "../types.js";

export default function TelegramOutputMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<TelegramStatus>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Risposte su Telegram"
      description="Se ingresso e uscita usano lo stesso bot, valgono le impostazioni della prima interfaccia configurata, di solito l’ingresso."
    >
      <div className="space-y-10">
        <Connection
          data={data}
          facts={data ? [
            { label: "Inviati dall’avvio", value: data.sentCount },
            { label: "Ultimo invio", value: localTime(data.lastSentAt) },
            { label: "Messaggi per risposta", value: data.maxReplyBubbles === 1 ? "Uno solo" : `Fino a ${data.maxReplyBubbles}` },
            { label: "Pausa minima tra i messaggi", value: seconds(data.bubbleDelayMs) },
            { label: "Suono", value: data.silentFollowups ? "Solo il primo messaggio" : "Ogni messaggio" },
          ] : []}
        />
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}
