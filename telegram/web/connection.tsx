import { CardDescription, CardTitle, Facts } from "@plaios/microfrontend";
import type { ComponentProps } from "react";

import type { TelegramStatus } from "./types.js";

/** Input and output share one bot, so both pages open with the same connection. */
export function Connection({ data, facts }: { data?: TelegramStatus; facts: ComponentProps<typeof Facts>["items"] }) {
  const { title, text } = describe(data);

  return (
    <section className="grid gap-x-8 gap-y-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="space-y-1">
        <CardTitle className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className={`size-2 shrink-0 rounded-full ${data?.connected ? "bg-success" : data ? "bg-warning" : "bg-input"}`}
          />
          {title}
        </CardTitle>
        <CardDescription>{text}</CardDescription>
      </div>
      {data ? <Facts items={facts} /> : null}
    </section>
  );
}

function describe(data?: TelegramStatus) {
  if (!data) {
    return {
      title: "Non attivo",
      text: "Crea un bot con @BotFather su Telegram, poi incolla nelle impostazioni il suo token e l’ID della tua chat.",
    };
  }

  if (!data.connected) {
    return {
      title: "Telegram non risponde",
      text: "PLAIOS riprova da solo. Se continua, controlla il token del bot nelle impostazioni.",
    };
  }

  return {
    title: "Collegato",
    text: "Scrivi al bot su Telegram: PLAIOS risponde nella stessa chat.",
  };
}
