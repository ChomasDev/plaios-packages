import { Button, Select, Switch } from "@plaios/microfrontend";
import { useEffect, useId, useState, type ReactNode } from "react";

import type { HomeAssistantEntity } from "../../../src/index.js";
import { HVAC_LABELS, degrees, reading } from "./readings.js";
import { isActive } from "./select.js";
import type { useControl } from "./use-control.js";

type Control = ReturnType<typeof useControl>;

interface ControlProps {
  entity: HomeAssistantEntity;
  control: Control;
}

const TOGGLES = new Set(["light", "switch", "fan", "input_boolean", "media_player"]);
const DONE_MS = 1_500;
const TEMPERATURE_STEP = 0.5;

/** The control at the end of a device's row, picked by domain. */
export function DeviceControl({ entity, control }: ControlProps) {
  if (TOGGLES.has(entity.domain)) return <PowerSwitch entity={entity} control={control} />;

  if (entity.domain === "cover") return <CoverButtons control={control} />;

  if (entity.domain === "lock") return <LockButton entity={entity} control={control} />;

  if (entity.domain === "scene" || entity.domain === "script") return <RunButton control={control} />;

  if (entity.domain === "climate") return <TargetStepper entity={entity} control={control} />;

  return <Reading>{reading(entity)}</Reading>;
}

/** A second line, only where one control is not enough. */
export function DeviceDetail({ entity, control }: ControlProps) {
  if (!entity.available) return null;

  if (entity.domain === "light" && isActive(entity)) {
    return (
      <Level
        label="Luminosità"
        min={1}
        value={entity.brightness ?? 100}
        control={control}
        onCommit={(value) => control.send("set_brightness", { value, expect: { brightness: value, state: "on" } })}
      />
    );
  }

  if (entity.domain === "cover") {
    return (
      <Level
        label="Apertura"
        value={entity.position ?? 0}
        control={control}
        onCommit={(value) => control.send("set_position", { value })}
      />
    );
  }

  if (entity.domain === "media_player" && entity.state !== "off") return <MediaControls entity={entity} control={control} />;

  if (entity.domain === "climate" && entity.hvacModes?.length) return <ModeSelect entity={entity} control={control} />;

  return null;
}

function PowerSwitch({ entity, control }: ControlProps) {
  const on = isActive(entity);

  // A pending call keeps the switch enabled, so it neither dims nor loses the focus on every tap.
  return (
    <Switch
      aria-label={entity.name}
      checked={on}
      disabled={control.disabled && !control.busy}
      onChange={() => void control.send(on ? "turn_off" : "turn_on", { expect: { state: on ? "off" : "on" } })}
    />
  );
}

function CoverButtons({ control }: { control: Control }) {
  return (
    <Buttons>
      <IconButton label="Apri" icon="up" control={control} onClick={() => control.send("open")} />
      <IconButton label="Ferma" icon="stop" control={control} onClick={() => control.send("stop")} />
      <IconButton label="Chiudi" icon="down" control={control} onClick={() => control.send("close")} />
    </Buttons>
  );
}

function LockButton({ entity, control }: ControlProps) {
  const locked = entity.state === "locked";

  function toggle() {
    if (locked && !window.confirm(`Aprire la serratura “${entity.name}”?`)) return;

    void control.send(locked ? "unlock" : "lock", { expect: { state: locked ? "unlocked" : "locked" } });
  }

  return (
    <Button variant="outline" size="sm" disabled={control.disabled} onClick={toggle}>
      {locked ? "Apri" : "Chiudi a chiave"}
    </Button>
  );
}

/** Runs a scene or script and briefly confirms it. */
function RunButton({ control }: { control: Control }) {
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!done) return;

    const timer = setTimeout(() => setDone(false), DONE_MS);

    return () => clearTimeout(timer);
  }, [done]);

  async function run() {
    if (await control.send("activate")) setDone(true);
  }

  return (
    <Button variant="outline" size="sm" disabled={control.disabled} onClick={() => void run()}>
      {done ? "Fatto" : control.busy ? "Avvio…" : "Avvia"}
    </Button>
  );
}

function TargetStepper({ entity, control }: ControlProps) {
  const target = entity.targetTemperature;

  if (target === undefined) return <Reading>{entity.currentTemperature === undefined ? "—" : degrees(entity.currentTemperature)}</Reading>;

  function step(delta: number) {
    const value = target! + delta;

    void control.send("set_temperature", { value, expect: { targetTemperature: value } });
  }

  return (
    <Buttons>
      <IconButton label="Abbassa la temperatura" icon="minus" control={control} onClick={() => step(-TEMPERATURE_STEP)} />
      <span className="min-w-12 text-center text-[15px] font-semibold">{degrees(target)}</span>
      <IconButton label="Alza la temperatura" icon="plus" control={control} onClick={() => step(TEMPERATURE_STEP)} />
    </Buttons>
  );
}

function ModeSelect({ entity, control }: ControlProps) {
  return (
    <Select
      aria-label={`Modalità di ${entity.name}`}
      className="mt-2 max-w-60"
      value={entity.state}
      disabled={control.disabled}
      onChange={(event) => void control.send("set_hvac_mode", { option: event.target.value, expect: { state: event.target.value } })}
    >
      {entity.hvacModes?.map((mode) => <option key={mode} value={mode}>{HVAC_LABELS[mode] ?? mode}</option>)}
    </Select>
  );
}

function MediaControls({ entity, control }: ControlProps) {
  return (
    <>
      <Level
        label="Volume"
        value={entity.volume ?? 20}
        control={control}
        onCommit={(value) => control.send("set_volume", { value })}
      />
      <div className="mt-2 flex flex-wrap justify-between gap-2">
        <Buttons>
          <IconButton label="Riproduci" icon="play" control={control} onClick={() => control.send("media_play")} />
          <IconButton label="Metti in pausa" icon="pause" control={control} onClick={() => control.send("media_pause")} />
          <IconButton label="Ferma" icon="stop" control={control} onClick={() => control.send("media_stop")} />
        </Buttons>
        <Buttons>
          <Button variant="ghost" size="sm" disabled={control.disabled} onClick={() => void control.send(entity.muted ? "unmute" : "mute")}>
            {entity.muted ? "Riattiva audio" : "Togli audio"}
          </Button>
          <IconButton label="Abbassa il volume" icon="minus" control={control} onClick={() => control.send("volume_down")} />
          <IconButton label="Alza il volume" icon="plus" control={control} onClick={() => control.send("volume_up")} />
        </Buttons>
      </div>
    </>
  );
}

interface LevelProps {
  label: string;
  value: number;
  min?: number;
  control: Control;
  onCommit(value: number): unknown;
}

/** A percentage that follows the drag and is sent once on release, so the device is not flooded with calls. */
function Level({ label, value: reported, min = 0, control, onCommit }: LevelProps) {
  const [value, setValue] = useState(reported);
  const id = useId();

  useEffect(() => setValue(reported), [reported]);

  function commit() {
    if (value !== reported) onCommit(value);
  }

  return (
    <div className="mt-1 flex items-center gap-3 text-sm text-muted-foreground">
      <label htmlFor={id} className="w-20 shrink-0">{label}</label>
      <input
        id={id}
        type="range"
        min={min}
        max={100}
        value={value}
        disabled={control.disabled}
        onChange={(event) => setValue(Number(event.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        className="h-8 min-w-0 flex-1 cursor-pointer accent-primary dark:scheme-dark"
      />
      <span className="w-10 shrink-0 text-right tabular-nums">{value}%</span>
    </div>
  );
}

function Reading({ children }: { children: ReactNode }) {
  return <span className="max-w-[55%] shrink-0 text-right text-[15px] font-semibold [overflow-wrap:anywhere]">{children}</span>;
}

function Buttons({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 items-center gap-1.5">{children}</div>;
}

const ICONS = {
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
  stop: "M7 7h10v10H7z",
  minus: "M6 12h12",
  plus: "M6 12h12M12 6v12",
  play: "M8 5.5v13l10-6.5z",
  pause: "M9 6v12M15 6v12",
};

function IconButton({ label, icon, control, onClick }: { label: string; icon: keyof typeof ICONS; control: Control; onClick(): unknown }) {
  return (
    <Button variant="outline" size="icon" aria-label={label} title={label} disabled={control.disabled} onClick={() => void onClick()}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={ICONS[icon]} />
      </svg>
    </Button>
  );
}
