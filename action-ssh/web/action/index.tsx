"use client";

import { useEffect, useState } from "react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfigurationEditor,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

import type { PublicDevice, SshControlInput, SshDashboard } from "../../src/index.js";

const SYSTEMS: Record<PublicDevice["os"], string> = { macos: "Mac", linux: "Linux", unknown: "Computer" };

export default function SshAction({ component, data, onSaveConfig }: MicrofrontendProps<SshDashboard>) {
  const [dashboard, setDashboard] = useState<SshDashboard | undefined>(data);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const [lastSummary, setLastSummary] = useState("");
  const devices = dashboard?.devices ?? [];

  useEffect(() => setDashboard(data), [data]);

  async function attempt(id: string, action: () => Promise<void>): Promise<void> {
    setBusy(id);
    setError("");
    setLastSummary("");

    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(undefined);
    }
  }

  async function run(actions: SshDashboard["actions"], input: SshControlInput): Promise<void> {
    const result = await actions.control(input);
    setLastSummary(result.summary);
    setDashboard((current) => current && { ...current, devices: result.devices, updatedAt: new Date().toISOString() });
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Computer remoti"
      description="PLAIOS controlla i tuoi Mac e computer Linux via SSH. Le chiavi private restano sul server."
      actions={data ? (
        <Button
          variant="outline"
          disabled={busy !== undefined}
          onClick={() => void attempt("refresh", async () => setDashboard(await data.actions.refresh()))}
        >
          {busy === "refresh" ? "Aggiornamento…" : "Aggiorna"}
        </Button>
      ) : null}
    >
      <div className="space-y-10">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2.5">
              {data ? null : <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-input" />}
              {data ? countLabel(devices.length) : "Non attivo"}
            </CardTitle>
            {devices.length ? null : (
              <CardDescription>
                {data ? "Segui i passi qui sotto per aggiungere il primo." : "Prepara un computer con i passi qui sotto, poi attiva il plugin."}
              </CardDescription>
            )}
          </CardHeader>
          <CardContent className="space-y-3">
            {devices.length ? (
              <ul className="divide-y">
                {devices.map((device) => (
                  <Device
                    key={device.id}
                    device={device}
                    isBusy={busy !== undefined}
                    onRun={(action) => data && attempt(device.id, () => run(data.actions, { deviceId: device.id, action }))}
                  />
                ))}
              </ul>
            ) : null}
            {error ? <Notice tone="error">{error}</Notice> : null}
            {lastSummary ? <Notice role="status">{lastSummary}</Notice> : null}
          </CardContent>
        </Card>
        <details open={!devices.length}>
          <summary className="w-fit rounded-md text-[17px] leading-6 font-semibold tracking-[-0.015em]">Aggiungi un computer</summary>
          <ol className="mt-3 max-w-[65ch] list-decimal space-y-3 pl-5 text-[15px] leading-6 marker:text-muted-foreground marker:[font-variant-numeric:normal]">
            <li>
              Sul server crea una chiave dedicata:
              <code className="mt-1.5 block overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-[13px]">
                ssh-keygen -t ed25519 -f ~/.ssh/agent-os-mac
              </code>
            </li>
            <li>
              Sul Mac apri Agent OS Remote e incolla il contenuto di <code className="font-mono text-[13px]">agent-os-mac.pub</code>. L’app
              attiva il login remoto.
            </li>
            <li>Nelle impostazioni qui sotto scrivi indirizzo, utente e percorso della chiave privata, poi salva.</li>
          </ol>
        </details>
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function countLabel(count: number): string {
  if (!count) return "Ancora nessun computer";

  return count === 1 ? "Un computer" : `${count} computer`;
}

function Device({ device, isBusy, onRun }: {
  device: PublicDevice;
  isBusy: boolean;
  onRun(action: "status" | "lock"): void;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-[15px] font-medium [overflow-wrap:anywhere]">{device.name}</p>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {SYSTEMS[device.os]}, {device.user}@{device.host}:{device.port}
        </p>
        {device.hasKey ? null : <Notice tone="warning" className="text-sm">Manca la chiave privata: aggiungi il suo percorso nelle impostazioni.</Notice>}
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={isBusy || !device.hasKey} onClick={() => onRun("status")}>Controlla stato</Button>
        <Button size="sm" variant="outline" disabled={isBusy || !device.hasKey} onClick={() => onRun("lock")}>Blocca schermo</Button>
      </div>
    </li>
  );
}
