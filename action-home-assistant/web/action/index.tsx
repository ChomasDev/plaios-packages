"use client";

import { useEffect, useState } from "react";
import {
  Button,
  ConfigurationEditor,
  Empty,
  Input,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  Select,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

import type {
  HomeAssistantControlInput,
  HomeAssistantDashboard,
  HomeAssistantEntity,
} from "../../src/index.js";
import { CameraGrid } from "./chat/camera-grid.js";
import { DeviceList } from "./chat/device-list.js";
import { HomeCameras } from "./chat/home-cameras.js";
import { HomeDevices } from "./chat/home-devices.js";
import { DOMAIN_LABELS } from "./chat/readings.js";
import { message } from "./chat/select.js";
import type { HomeAssistantData } from "./chat/types.js";
import { HOME_CAMERAS_OPENUI, HOME_DEVICES_OPENUI } from "./openui.js";

export const openui = [
  { ...HOME_CAMERAS_OPENUI, component: HomeCameras },
  { ...HOME_DEVICES_OPENUI, component: HomeDevices },
];

const ALL_KINDS = "all";
const time = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit" });

export default function HomeAssistantAction({ component, data, onSaveConfig }: MicrofrontendProps<HomeAssistantData>) {
  const [dashboard, setDashboard] = useState<HomeAssistantDashboard | undefined>(data);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState(ALL_KINDS);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const entities = dashboard?.entities ?? [];
  const query = search.trim().toLowerCase();
  const shown = entities.filter((entity) => (kind === ALL_KINDS || entity.domain === kind) && matches(entity, query));
  const cameras = shown.filter(({ domain }) => domain === "camera");
  const groups = groupDevices(shown.filter(({ domain }) => domain !== "camera"));

  useEffect(() => setDashboard(data), [data]);

  async function refresh() {
    if (!data?.actions.refresh) return;

    setRefreshing(true);
    setError("");

    try {
      setDashboard(await data.actions.refresh());
    } catch (reason) {
      setError(message(reason));
    } finally {
      setRefreshing(false);
    }
  }

  async function control(input: HomeAssistantControlInput) {
    const next = await data!.actions.control(input);
    setDashboard(next);

    return next;
  }

  const refreshButton = (
    <Button variant={dashboard?.connected ? "ghost" : "outline"} disabled={refreshing || !data?.actions.refresh} onClick={() => void refresh()}>
      {refreshing ? "Aggiornamento…" : "Aggiorna"}
    </Button>
  );

  return (
    <MicrofrontendFrame
      component={component}
      title="Home Assistant"
      description="Guarda le telecamere e comanda i dispositivi di casa."
    >
      <div className="@container space-y-10">
        {!dashboard ? <Notice>Collega Home Assistant nelle impostazioni per vedere i tuoi dispositivi.</Notice> : null}
        {dashboard && !dashboard.connected ? (
          <div className="space-y-3">
            <Notice tone="error">
              Home Assistant non risponde. Controlla indirizzo e token nelle impostazioni.
              {dashboard.error ? <span className="block">{dashboard.error}</span> : null}
            </Notice>
            {refreshButton}
          </div>
        ) : null}
        {error ? <Notice tone="error">Aggiornamento non riuscito. {error}</Notice> : null}

        {entities.length ? (
          <>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Cerca un dispositivo o una stanza"
                  aria-label="Cerca tra i dispositivi"
                  className="flex-1 basis-60"
                />
                <Select
                  aria-label="Tipo di dispositivo"
                  value={kind}
                  onChange={(event) => setKind(event.target.value)}
                  className="w-auto flex-1 basis-40 @lg:max-w-56"
                >
                  <option value={ALL_KINDS}>Tutti i tipi</option>
                  {kindsOf(entities).map((domain) => <option key={domain} value={domain}>{kindLabel(domain)}</option>)}
                </Select>
                {refreshButton}
              </div>
              <p className="text-sm text-muted-foreground">{summary(entities, dashboard?.updatedAt)}</p>
            </div>

            {cameras.length ? (
              <Group title="Telecamere">
                <div className="pt-2"><CameraGrid cameras={cameras} data={data} /></div>
              </Group>
            ) : null}

            {groups.length ? (
              <div className="grid items-start gap-x-16 gap-y-10 @4xl:grid-cols-2">
                {groups.map(({ title, devices }) => (
                  <Group key={title} title={title}>
                    <DeviceList devices={devices} control={data ? control : undefined} />
                  </Group>
                ))}
              </div>
            ) : null}

            {shown.length ? null : <Empty title="Nessun dispositivo trovato">Prova con un’altra parola o scegli “Tutti i tipi”.</Empty>}
          </>
        ) : null}

        {dashboard?.connected && !entities.length ? (
          <Empty title="Nessun dispositivo" action={refreshButton}>
            Home Assistant risponde, ma non espone dispositivi dei tipi scelti nelle impostazioni.
          </Empty>
        ) : null}

        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <InstanceSummary component={component} />
      </div>
    </MicrofrontendFrame>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0">
      <h2 className="pb-1 text-[17px] leading-6 font-semibold tracking-[-0.015em]">{title}</h2>
      {children}
    </section>
  );
}

function matches(entity: HomeAssistantEntity, query: string): boolean {
  return `${entity.name} ${entity.area ?? ""} ${entity.entityId} ${entity.state}`.toLowerCase().includes(query);
}

/** Rooms first, in alphabetical order; devices without a room follow by type. */
function groupDevices(devices: readonly HomeAssistantEntity[]) {
  const rooms = [...new Set(devices.flatMap(({ area }) => area ?? []))].sort((left, right) => left.localeCompare(right, "it"));
  const order = Object.keys(DOMAIN_LABELS);
  const sorted = [...devices].sort((left, right) => order.indexOf(left.domain) - order.indexOf(right.domain));
  const kinds = [...new Set(sorted.filter(({ area }) => !area).map(({ domain }) => domain))];

  return [
    ...rooms.map((room) => ({ title: room, devices: sorted.filter(({ area }) => area === room) })),
    ...kinds.map((kind) => ({
      title: kindLabel(kind),
      devices: sorted.filter(({ area, domain }) => !area && domain === kind),
    })),
  ];
}

function kindsOf(entities: readonly HomeAssistantEntity[]): string[] {
  const present = new Set(entities.map(({ domain }) => domain));

  return [...present].sort((left, right) => kindLabel(left).localeCompare(kindLabel(right), "it"));
}

function kindLabel(domain: string): string {
  return DOMAIN_LABELS[domain] ?? domain;
}

function summary(entities: readonly HomeAssistantEntity[], updatedAt?: string): string {
  const offline = entities.filter(({ available }) => !available).length;
  const parts = [
    `${entities.length} ${entities.length === 1 ? "dispositivo" : "dispositivi"}`,
    offline && `${offline} non ${offline === 1 ? "raggiungibile" : "raggiungibili"}`,
    updatedAt && `aggiornati alle ${time.format(new Date(updatedAt))}`,
  ];

  return parts.filter(Boolean).join(", ");
}
