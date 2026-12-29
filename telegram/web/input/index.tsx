"use client";

import {
  Badge, Card, CardContent, CardDescription, CardHeader, CardTitle,
  ConfigurationEditor, InstanceSummary, MicrofrontendFrame, type MicrofrontendProps,
} from "@plaios/microfrontend";
import { localTime, type TelegramStatus } from "../types.js";

export default function TelegramInputMicrofrontend({
  component, data, onSaveConfig,
}: MicrofrontendProps<TelegramStatus>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Telegram input"
      description="Set how long to group consecutive texts and how to deliver replies from the shared bot."
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle>Polling</CardTitle>
                <Badge variant={data?.connected ? "success" : "outline"}>
                  {data?.connected ? "Listening" : "Waiting"}
                </Badge>
              </div>
              <CardDescription>Activity since the bot started.</CardDescription>
            </CardHeader>
            <CardContent>
              <dl className="grid grid-cols-[auto_1fr] gap-3 text-sm">
                <dt>Received</dt><dd className="text-right tabular-nums">{data?.receivedCount ?? "—"}</dd>
                <dt>In queue</dt><dd className="text-right tabular-nums">{data?.waiting ?? "—"}</dd>
                <dt>Last poll</dt><dd className="text-right">{localTime(data?.lastPolledAt)}</dd>
              </dl>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Consecutive messages</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p>{data?.inputDebounceMs
                ? `Texts from one sender form a single request after a pause of ${data.inputDebounceMs / 1000} s.`
                : "Each text starts a separate request."}</p>
              <p>Commands, replies and media stay separate. New requests wait their turn while the agent is busy.</p>
            </CardContent>
          </Card>
          <InstanceSummary component={component} />
        </div>
      </div>
    </MicrofrontendFrame>
  );
}
