"use client";

import type { MicrofrontendProps } from "@plaios/microfrontend";

import { WhatsappPage, type WhatsappData } from "../whatsapp-page.js";

/** Input, output and the send action share one instance, so they share one page. */
export default function WhatsappOutputMicrofrontend(props: MicrofrontendProps<WhatsappData>) {
  return <WhatsappPage {...props} />;
}

export const openui = [];
