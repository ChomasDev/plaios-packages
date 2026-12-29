"use client";

import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  InstanceSummary,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

interface DesktopData {
  listening?: boolean;
  url?: string;
  token?: string;
  tokenGenerated?: boolean;
  pairLink?: string;
  devices?: Array<{ device: string; connectedAt: string }>;
}

export default function DesktopMicrofrontend({ component, data, onSaveConfig }: MicrofrontendProps<DesktopData>) {
  const [copied, setCopied] = useState<string>();
  const copy = (label: string, value?: string) => {
    if (!value) return;
    void navigator.clipboard.writeText(value).then(() => setCopied(label));
  };
  const devices = data?.devices ?? [];
  return (
    <MicrofrontendFrame
      component={component}
      title="PLAIOS Desktop"
      description="Pair the macOS app to talk to PLAIOS by voice or text and let it run commands on your Mac."
    >
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(22rem,0.6fr)]">
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>Pair a Mac</CardTitle>
                  <CardDescription>With the app installed, one click pairs it. Or paste the address and token on its sign-in screen.</CardDescription>
                </div>
                <Badge variant={data?.listening ? "default" : "secondary"}>{data?.listening ? "Listening" : "Waiting"}</Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <Field label="Address" value={data?.url} onCopy={() => copy("url", data?.url)} copied={copied === "url"} />
              <Field label="Token" value={data?.token ? "•".repeat(16) : undefined} onCopy={() => copy("token", data?.token)} copied={copied === "token"} />
              {data?.tokenGenerated && (
                <p className="text-xs text-muted-foreground">This token changes on every reload. Set a fixed token below to stay paired.</p>
              )}
              <Button disabled={!data?.pairLink} onClick={() => { if (data?.pairLink) window.location.href = data.pairLink; }}>
                Open in PLAIOS Desktop
              </Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Connected Macs</CardTitle>
              <CardDescription>Commands from the agent run on the Mac that asked, or the last active one.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {devices.length === 0 && <p className="text-sm text-muted-foreground">No Mac connected yet.</p>}
              {devices.map((device) => (
                <div key={device.device + device.connectedAt} className="flex items-center justify-between rounded-md border px-3 py-2">
                  <span className="flex items-center gap-2 text-sm"><span className="size-2 rounded-full bg-emerald-500" />{device.device}</span>
                  <span className="text-xs text-muted-foreground">since {new Date(device.connectedAt).toLocaleTimeString()}</span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
          <InstanceSummary component={component} />
        </div>
      </div>
    </MicrofrontendFrame>
  );
}

function Field({ label, value, onCopy, copied }: { label: string; value?: string; onCopy: () => void; copied: boolean }) {
  return (
    <div className="flex items-center gap-3 rounded-md border px-3 py-2">
      <span className="w-16 text-[10px] uppercase tracking-[0.18em] text-muted-foreground">{label}</span>
      <code className="flex-1 truncate font-mono text-xs">{value ?? "—"}</code>
      <Button variant="ghost" size="sm" onClick={onCopy} disabled={!value}>{copied ? "Copied" : "Copy"}</Button>
    </div>
  );
}

export const openui = [];
