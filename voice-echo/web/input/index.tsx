"use client";

import type { MicrofrontendProps } from "@plaios/microfrontend";
import { VoiceEchoPage, type VoiceEchoData } from "../voice-echo-page.js";

export default function VoiceEchoInputMicrofrontend(props: MicrofrontendProps<VoiceEchoData>) {
  return <VoiceEchoPage {...props} />;
}

export const openui = [];
