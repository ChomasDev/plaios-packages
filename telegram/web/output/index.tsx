"use client";

import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
  ConfigurationEditor, InstanceSummary, MicrofrontendFrame, type MicrofrontendProps,
} from "@plaios/microfrontend";
import { localTime, type TelegramStatus } from "../types.js";

export default function TelegramOutputMicrofrontend({
  component, data, onSaveConfig,
}: MicrofrontendProps<TelegramStatus>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Telegram output"
      description="When the input and output share a bot, change its settings on the first configured interface, usually Telegram input."
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Delivery</CardTitle>
              <CardDescription>Current settings and confirmed sends since startup.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[auto_1fr] gap-3 text-sm">
                <dt>Messages sent</dt><dd className="text-right tabular-nums">{data?.sentCount ?? "—"}</dd>
                <dt>Last send</dt><dd className="text-right">{localTime(data?.lastSentAt)}</dd>
                <dt>Reply bubbles</dt><dd className="text-right">{data?.maxReplyBubbles ?? "—"}</dd>
                <dt>Minimum gap</dt><dd className="text-right">{data ? `${data.bubbleDelayMs / 1000} s` : "—"}</dd>
                <dt>Follow-ups</dt><dd className="text-right">{data ? (data.silentFollowups ? "Silent" : "Normal") : "—"}</dd>
              </dl>
            </CardContent>
          </Card>
          <InstanceSummary component={component} />
        </div>
      </div>
    </MicrofrontendFrame>
  );
}
