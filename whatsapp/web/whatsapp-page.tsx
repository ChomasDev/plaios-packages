"use client";

import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  Input,
  InstanceSummary,
  MicrofrontendFrame,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

interface RecentMessage {
  at: string;
  from: string;
  name?: string;
  handling: "agent" | "guest" | "ignored" | "rate-limited";
  preview: string;
}

interface WhatsappStatus {
  state: "idle" | "connecting" | "qr" | "open" | "logged-out" | "closed";
  me?: string;
  qr?: string;
  lastError?: string;
  owner: string;
  guests: "off" | "allowlist" | "everyone";
  guestNumbers: string[];
  contacted: string[];
  notifyOwner: boolean;
  recent: RecentMessage[];
}

export interface WhatsappData extends WhatsappStatus {
  actions: {
    status(): Promise<WhatsappStatus>;
    pairingCode(phone: string): Promise<{ code?: string; error?: string }>;
    logout(): Promise<{ ok: boolean }>;
  };
}

const STATE_LABEL: Record<WhatsappStatus["state"], string> = {
  idle: "Not started",
  connecting: "Connecting",
  qr: "Waiting for link",
  open: "Linked",
  "logged-out": "Unlinked",
  closed: "Reconnecting",
};

const HANDLING_LABEL: Record<RecentMessage["handling"], string> = {
  agent: "you · full agent",
  guest: "guest agent",
  ignored: "not answered",
  "rate-limited": "rate-limited",
};

const GUEST_LABEL: Record<WhatsappStatus["guests"], string> = {
  off: "Only you get answers. Others are forwarded to you, not answered.",
  allowlist: "Listed numbers and people you messaged get the guest agent.",
  everyone: "Everyone gets the guest agent.",
};

export function WhatsappPage({ component, data, onSaveConfig }: MicrofrontendProps<WhatsappData>) {
  const [status, setStatus] = useState<WhatsappStatus | undefined>(data);
  const [phone, setPhone] = useState("");
  const [pairing, setPairing] = useState<{ code?: string; error?: string }>();

  // The QR changes every ~20 seconds until the phone scans it.
  useEffect(() => {
    if (!data?.actions) return;
    let alive = true;
    const refresh = () => data.actions.status().then((next) => { if (alive) setStatus(next); }).catch(() => undefined);
    const timer = setInterval(refresh, status?.state === "open" ? 10_000 : 2_000);
    return () => { alive = false; clearInterval(timer); };
  }, [data, status?.state]);

  const state = status?.state ?? "idle";

  return (
    <MicrofrontendFrame
      component={component}
      title="WhatsApp"
      description="A dedicated WhatsApp number linked as a device. Your own number gets the full agent; anyone else gets a closed guest agent with no access to your memory, tools or home."
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle>Link</CardTitle>
                <Badge variant={state === "open" ? "success" : "outline"}>{STATE_LABEL[state]}</Badge>
              </div>
              <CardDescription>
                {state === "open"
                  ? `Linked as ${status?.me ?? "this number"}.`
                  : "On the phone with the PLAIOS number: WhatsApp › Linked devices › Link a device, then scan."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              {status?.qr && state === "qr" ? (
                <img src={status.qr} alt="WhatsApp link QR code" className="mx-auto w-64 rounded-md bg-white p-2" />
              ) : null}
              {state !== "open" ? (
                <div className="space-y-2">
                  <p className="text-muted-foreground">Or link with a code: enter the PLAIOS number.</p>
                  <div className="flex gap-2">
                    <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+39 333 1234567" />
                    <Button
                      variant="outline"
                      disabled={!data?.actions || !phone.trim()}
                      onClick={() => data?.actions.pairingCode(phone).then(setPairing)}
                    >
                      Code
                    </Button>
                  </div>
                  {pairing?.code ? <p className="font-mono text-lg tracking-widest">{pairing.code}</p> : null}
                  {pairing?.error ? <p className="text-destructive">{pairing.error}</p> : null}
                </div>
              ) : (
                <Button variant="outline" onClick={() => data?.actions.logout()}>Unlink</Button>
              )}
              {status?.lastError ? <p className="text-xs text-muted-foreground">Last error: {status.lastError}</p> : null}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Who gets answers</CardTitle>
              <CardDescription>{status ? GUEST_LABEL[status.guests] : "Not running."}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Full agent" value={status?.owner ?? "—"} />
              <Row label="Allowlist" value={status?.guestNumbers.join(", ") || "—"} />
              <Row label="Messaged by you" value={status?.contacted.join(", ") || "—"} />
              <Row label="Forward to you" value={status?.notifyOwner ? "yes" : "no"} />
            </CardContent>
          </Card>
          <InstanceSummary component={component} />
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent messages</CardTitle>
          <CardDescription>Since the last restart, newest first.</CardDescription>
        </CardHeader>
        <CardContent>
          {!status?.recent.length ? (
            <div className="grid min-h-32 place-items-center rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              No WhatsApp messages yet.
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {status.recent.map((message) => (
                <article key={`${message.at}-${message.from}`} className="space-y-1 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code className="text-xs font-semibold">{message.name ? `${message.name} · ${message.from}` : message.from}</code>
                    <Badge variant={message.handling === "agent" ? "success" : "outline"}>{HANDLING_LABEL[message.handling]}</Badge>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-6">{message.preview}</p>
                  <time className="text-xs text-muted-foreground">{message.at}</time>
                </article>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </MicrofrontendFrame>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-mono text-xs">{value}</span>
    </div>
  );
}
