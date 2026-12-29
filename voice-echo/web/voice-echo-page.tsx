"use client";

import { useEffect, useState, type ReactNode } from "react";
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
import type { VoiceEchoStatus } from "../src/voice-echo.js";
import { toIdList, toggleId } from "./permissions.js";

export interface VoiceEchoData {
  status(): Promise<VoiceEchoStatus>;
  enrol(): Promise<{ error?: string }>;
  cancelEnrolment(): Promise<object>;
  deleteProfile(): Promise<object>;
}

const REFRESH_MS = 3_000;
const ENROLMENT_REFRESH_MS = 1_000;
const ENROLMENT_SECONDS = 20;

export function VoiceEchoPage({ component, data, onSaveConfig }: MicrofrontendProps<VoiceEchoData>) {
  const [status, setStatus] = useState<VoiceEchoStatus>();
  const isEnrolling = Boolean(status && status.enrolment !== "off");

  useEffect(() => {
    if (!data?.status) return;

    let isAlive = true;
    const refresh = () => data.status()
      .then((next) => { if (isAlive) setStatus(next); })
      .catch(() => undefined);
    void refresh();
    const timer = setInterval(refresh, isEnrolling ? ENROLMENT_REFRESH_MS : REFRESH_MS);

    return () => {
      isAlive = false;
      clearInterval(timer);
    };
  }, [data, isEnrolling]);

  return (
    <MicrofrontendFrame
      component={component}
      title="Voice Echo"
      description="Live conversations through an Amazon Echo running echo-dot-assist. Your voice gets the tools you choose for yourself; every other voice gets the guest list."
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-5">
          {status ? (
            <PermissionsCard
              key={`${status.ownerCapabilities.join()}|${status.guestCapabilities.join()}`}
              status={status}
              onSave={onSaveConfig && ((permissions) => onSaveConfig({ ...component.config, ...permissions }))}
            />
          ) : null}
          <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        </div>
        <div className="space-y-5">
          <StatusCard status={status} />
          {status && data ? <VoiceCard status={status} data={data} /> : null}
          <InstanceSummary component={component} />
        </div>
      </div>
    </MicrofrontendFrame>
  );
}

function StatusCard({ status }: { status?: VoiceEchoStatus }) {
  const isConnected = status?.connection === "connected";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle>Echo</CardTitle>
          <Badge variant={isConnected ? "success" : "outline"}>
            {status ? (isConnected ? "Connected" : "Connecting") : "Not running"}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <Row label="Address">{status?.host ?? "—"}</Row>
        {status?.device ? <Row label="Device">{status.device}</Row> : null}
        {status?.room ? <Row label="Room">{status.room}</Row> : null}
        <Row label="Conversation">{status?.isTalking ? "in progress" : "none"}</Row>
        <Row label="Today">{status ? `${status.minutesToday} of ${status.dailyMinutes} min` : "—"}</Row>
        {status?.lastError ? <p className="text-xs text-destructive">{status.lastError}</p> : null}
      </CardContent>
    </Card>
  );
}

function VoiceCard({ status, data }: { status: VoiceEchoStatus; data: VoiceEchoData }) {
  const [error, setError] = useState<string>();
  const enrol = () => data.enrol().then((result) => setError(result.error));

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle>Your voice</CardTitle>
          <Badge variant={status.enrolledAt ? "success" : "outline"}>
            {status.enrolledAt ? "Recorded" : "Not recorded"}
          </Badge>
        </div>
        <CardDescription>
          {status.enrolledAt
            ? "Only a voice print is kept, on this server. Sentences under about two seconds count as a guest."
            : "Until you record it, everyone is a guest, you included."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!status.ownerConfigured ? <p>Set AGENT_OS_USER_ID on the host. Until then every voice is a guest.</p> : null}
        {status.recognition === "loading" ? <p>Preparing voice recognition (29 MB, once)…</p> : null}
        {status.recognition === "failed" ? <p className="text-destructive">Voice recognition is off: everyone is a guest.</p> : null}
        <EnrolmentProgress status={status} />
        <div className="flex flex-wrap gap-2">
          {status.enrolment === "off" ? (
            <Button disabled={status.recognition !== "ready"} onClick={enrol}>
              {status.enrolledAt ? "Record again" : "Record my voice"}
            </Button>
          ) : (
            <Button variant="outline" onClick={() => data.cancelEnrolment()}>Cancel</Button>
          )}
          {status.enrolledAt ? <Button variant="outline" onClick={() => data.deleteProfile()}>Delete</Button> : null}
        </div>
        {error ? <p className="text-destructive">{error}</p> : null}
        <Row label="Last voice"><LastVoice status={status} /></Row>
        <Row label="Needed to be you">{status.threshold}</Row>
      </CardContent>
    </Card>
  );
}

function EnrolmentProgress({ status }: { status: VoiceEchoStatus }) {
  if (status.enrolment === "waiting") {
    return <p>Say the wake word to the Echo, then talk normally from where you usually stand. Nobody else should speak.</p>;
  }

  if (status.enrolment === "recording") {
    return <p>Keep talking: {Math.floor(status.enrolmentSeconds)} of {ENROLMENT_SECONDS} seconds.</p>;
  }

  return null;
}

function LastVoice({ status }: { status: VoiceEchoStatus }) {
  if (!status.lastVoice) return "—";

  const { score, isOwner } = status.lastVoice;

  return `${score === undefined ? "too short" : score.toFixed(2)} · ${isOwner ? "you" : "guest"}`;
}

function PermissionsCard({ status, onSave }: {
  status: VoiceEchoStatus;
  onSave?: (permissions: { ownerCapabilities: string; guestCapabilities: string }) => void | Promise<void>;
}) {
  const [owner, setOwner] = useState(status.ownerCapabilities);
  const [guest, setGuest] = useState(status.guestCapabilities);
  const [error, setError] = useState<string>();
  const hasAll = owner.includes("*");

  async function save(): Promise<void> {
    setError(undefined);

    try {
      await onSave?.({ ownerCapabilities: toIdList(owner), guestCapabilities: toIdList(guest) });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Who can use what</CardTitle>
        <CardDescription>
          A recording or a cloned voice can pass for yours, so think twice before giving your voice tools that run commands.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={hasAll}
            onChange={() => setOwner(hasAll ? status.capabilities.map(({ id }) => id) : ["*"])}
          />
          I can use every tool, including ones added later
        </label>
        <div className="max-h-96 overflow-auto rounded-lg border">
          <table className="w-full text-left">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b">
                <th className="p-3 font-medium">Tool</th>
                <th className="p-3 font-medium">Me</th>
                <th className="p-3 font-medium">Guests</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {status.capabilities.map(({ id, description, ownerOnly }) => (
                <tr key={id}>
                  <td className="p-3">
                    <code className="text-xs font-semibold">{id}</code>
                    <p className="line-clamp-2 text-xs text-muted-foreground">{description}</p>
                  </td>
                  <td className="p-3">
                    <input
                      type="checkbox"
                      aria-label={`${id} for me`}
                      disabled={hasAll}
                      checked={hasAll || owner.includes(id)}
                      onChange={() => setOwner(toggleId(owner, id))}
                    />
                  </td>
                  <td className="p-3">
                    <input
                      type="checkbox"
                      aria-label={`${id} for guests`}
                      checked={!ownerOnly && (guest.includes("*") || guest.includes(id))}
                      disabled={ownerOnly || guest.includes("*")}
                      onChange={() => setGuest(toggleId(guest, id))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">
          Only your recognised voice can use a paired screen.{" "}
          Guests can never touch these Home Assistant devices: {status.guestBlockedDomains.join(", ") || "none blocked"}.
          home-assistant.jev takes free text and escapes this block, so think twice before giving it to guests.
        </p>
        <Button disabled={!onSave} onClick={save}>Save permissions</Button>
        {error ? <p className="text-destructive">{error}</p> : null}
      </CardContent>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-mono text-xs">{children}</span>
    </div>
  );
}
