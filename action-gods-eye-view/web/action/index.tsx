"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  CardDescription,
  CardTitle,
  ConfigurationEditor,
  Input,
  InstanceSummary,
  MicrofrontendFrame,
  Notice,
  Segmented,
  type MicrofrontendProps,
} from "@plaios/microfrontend";

import type {
  GodsEyeViewCommandEnvelope,
  GodsEyeViewDashboard,
  GodsEyeViewLayer,
  GodsEyeViewOutput,
} from "../../src/index.js";

type BridgeStatus = "loading" | "ready" | "working" | "error";

const LAYERS: Array<{ value: GodsEyeViewLayer | ""; label: string }> = [
  { value: "cameras", label: "Telecamere" },
  { value: "flights", label: "Aerei" },
  { value: "vessels", label: "Navi" },
  { value: "satellites", label: "Satelliti" },
  { value: "traffic", label: "Traffico" },
  { value: "all", label: "Tutto" },
];

const BRIDGE: Record<BridgeStatus, { label: string; dot: string }> = {
  loading: { label: "Caricamento del globo", dot: "bg-input" },
  ready: { label: "Pronto", dot: "bg-success" },
  working: { label: "Sto spostando la vista", dot: "bg-warning" },
  error: { label: "Il globo non ha eseguito il comando", dot: "bg-destructive" },
};

const MESSAGE_TYPE = "agent-os:gods-eye-view";

export default function GodsEyeViewAction({
  component,
  data,
  onSaveConfig,
}: MicrofrontendProps<GodsEyeViewDashboard>) {
  const [prompt, setPrompt] = useState("");
  const [activeView, setActiveView] = useState<GodsEyeViewOutput | null>(
    data?.lastView ?? null,
  );
  const [frameUrl, setFrameUrl] = useState(() =>
    embeddedUrl(data?.lastView?.url ?? data?.baseUrl),
  );
  const [serverReady, setServerReady] = useState(data?.serverReady ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(data?.serverError ?? "");
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus>("loading");
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const lastSequence = useRef(data?.lastView?.commandSequence ?? 0);
  const pending = useRef<GodsEyeViewCommandEnvelope[]>([]);

  const frameOrigin = useMemo(() => {
    try {
      return new URL(frameUrl).origin;
    } catch {
      return null;
    }
  }, [frameUrl]);

  useEffect(() => {
    setActiveView(data?.lastView ?? null);
    setFrameUrl(embeddedUrl(data?.lastView?.url ?? data?.baseUrl));
    setServerReady(data?.serverReady ?? false);
    setError(data?.serverError ?? "");
  }, [data?.baseUrl, data?.lastView, data?.serverError, data?.serverReady]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frameOrigin || event.source !== iframeRef.current?.contentWindow ||
          event.origin !== frameOrigin || event.data?.type !== MESSAGE_TYPE) return;

      if (
        event.data.kind === "prompt" &&
        typeof event.data.prompt === "string"
      ) {
        void ask(event.data.prompt);
        return;
      }
      setBridgeStatus(event.data.ok ? "ready" : "error");
      if (!event.data.ok)
        setError(String(event.data.error || "Il globo non ha eseguito il comando."));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameOrigin]);

  useEffect(() => {
    if (!data?.actions.sync) return;
    let stopped = false;
    const poll = async () => {
      try {
        const update = await data.actions.sync(lastSequence.current);
        if (stopped) return;

        setServerReady(update.serverReady);
        if (update.serverError) setError(update.serverError);

        if (!update.serverReady) return;

        if (update.lastView) setActiveView(update.lastView);
        if (update.commands.length) {
          pending.current.push(...update.commands);
          lastSequence.current = Math.max(
            ...update.commands.map((item) => item.sequence),
          );
          const latestUrl = embeddedUrl(update.commands.at(-1)?.url);
          if (latestUrl && latestUrl !== frameUrl) {
            setBridgeStatus("loading");
            setFrameUrl(latestUrl);
          } else {
            flushCommands();
          }
        }
      } catch (reason) {
        if (!stopped)
          setError(reason instanceof Error ? reason.message : String(reason));
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1_200);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [data?.actions, frameUrl]);

  function flushCommands(): void {
    const frame = iframeRef.current?.contentWindow;
    if (!frame || !frameOrigin || pending.current.length === 0) return;

    setBridgeStatus("working");
    for (const envelope of pending.current.splice(0)) {
      frame.postMessage(
        {
          type: MESSAGE_TYPE,
          requestId: String(envelope.sequence),
          commands: envelope.commands,
        },
        frameOrigin,
      );
    }
  }

  async function ask(
    query = prompt,
    layer: GodsEyeViewLayer | null = null,
  ): Promise<void> {
    if (!data?.actions.open || !query.trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await data.actions.open({
        query: query.trim(),
        location: null,
        layer,
        deviceId: null,
        openOnMac: false,
      });
      setActiveView(result);
      setServerReady(true);
      setFrameUrl(embeddedUrl(result.url));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const canShowGlobe = serverReady && frameOrigin !== null;
  const place = activeView?.location;

  function showLayer(layer: GodsEyeViewLayer | "") {
    if (!layer) return;

    const { label } = LAYERS.find(({ value }) => value === layer) ?? { label: layer };
    void ask(`Mostra ${label.toLowerCase()}${place ? ` a ${place}` : ""}`, layer);
  }

  return (
    <MicrofrontendFrame
      component={component}
      title="Occhio di Dio"
      description="Un globo in tempo reale con telecamere, aerei, navi e satelliti. Chiedi un luogo qui o in chat."
      actions={canShowGlobe ? (
        <Button variant="outline" onClick={() => window.open(frameUrl, "_blank", "noopener,noreferrer")}>Apri a tutta pagina</Button>
      ) : null}
    >
      <div className="space-y-10">
        <section aria-label="Globo" className="space-y-4">
          {data && !data.mapboxReady ? (
            <Notice tone="warning">Manca il token Mapbox, che serve a disegnare il globo. Aggiungilo nelle impostazioni qui sotto.</Notice>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}

          {data ? (
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void ask();
              }}
            >
              <Input
                aria-label="Cosa vuoi vedere"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="Mostra le telecamere a Treviso"
              />
              <Button type="submit" className="h-10" disabled={busy || !prompt.trim()}>{busy ? "Ricerca…" : "Mostra"}</Button>
            </form>
          ) : null}
          {data ? <Segmented label="Cosa mostrare" value={activeView?.layer ?? ""} options={LAYERS} onChange={showLayer} /> : null}
          {activeView?.coverageNotice ? <Notice role="status">{activeView.coverageNotice}</Notice> : null}

          {canShowGlobe ? (
            <>
              <iframe
                ref={iframeRef}
                key={frameUrl}
                className="block h-[clamp(26rem,68vh,56rem)] w-full rounded-2xl border bg-muted"
                src={frameUrl}
                title="Globo in tempo reale"
                allow="microphone; camera; geolocation; clipboard-write; fullscreen"
                onLoad={() => {
                  setBridgeStatus("ready");
                  flushCommands();
                }}
              />
              <p role="status" className="flex flex-wrap items-center gap-x-2.5 text-sm text-muted-foreground">
                <span aria-hidden="true" className={`size-2 rounded-full ${BRIDGE[bridgeStatus].dot}`} />
                {BRIDGE[bridgeStatus].label}
                {place ? <span className="min-w-0 [overflow-wrap:anywhere]">{place}</span> : null}
                {activeView?.coordinates ? (
                  <span>
                    {activeView.coordinates.latitude.toFixed(4)}, {activeView.coordinates.longitude.toFixed(4)}
                  </span>
                ) : null}
              </p>
            </>
          ) : (
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2.5">
                <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${data ? "bg-warning" : "bg-input"}`} />
                {data ? "Il globo non è ancora partito" : "Non attivo"}
              </CardTitle>
              <CardDescription>
                {data
                  ? "Compare qui appena il suo server locale è pronto."
                  : "Aggiungi un token pubblico Mapbox nelle impostazioni, poi attiva il plugin."}
              </CardDescription>
            </div>
          )}
        </section>
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <div className="space-y-4">
          <p className="max-w-[65ch] text-sm leading-6 text-muted-foreground">
            In chat basta dire “{data?.protocolTrigger ?? "occhio di dio"}”. Il globo è{" "}
            {data ? (
              <a href={data.repositoryUrl} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
                God’s Eye View
              </a>
            ) : "God’s Eye View"}{" "}
            di Bilawal Sidhu, con licenza MIT.
          </p>
          <InstanceSummary component={component} />
        </div>
      </div>
    </MicrofrontendFrame>
  );
}

function embeddedUrl(value?: string): string {
  if (!value) return "";

  try {
    const url = new URL(value);
    url.searchParams.set("agent_os", "1");
    return url.href;
  } catch {
    return value;
  }
}
