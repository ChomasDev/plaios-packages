"use client";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  InstanceSummary,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

/** Input and output share one instance, built from the input's settings. */
export default function VoiceEchoOutputMicrofrontend({ component }: MicrofrontendProps) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Voice Echo"
      description="Speaks PLAIOS messages on the Echo. Everyone in the room hears them."
    >
      <Card>
        <CardHeader>
          <CardTitle>Settings</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          The Echo&apos;s address, voices and permissions are on the Voice Echo input page.
        </CardContent>
      </Card>
      <InstanceSummary component={component} />
    </MicrofrontendFrame>
  );
}

export const openui = [];
