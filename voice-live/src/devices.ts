import { useEffect, useState } from "react";
import { isProfile, type AudioProfile, type VoiceBridge } from "./session.js";

// Device selection stays in the browser that owns the microphone.
const INPUT_KEY = "plaios.voice-live.input";
const OUTPUT_KEY = "plaios.voice-live.output";
const profileKey = (instanceId: string) => `plaios.voice-live.profile.${instanceId}`;

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/** What the owner chose for this browser. A device set by the host wins over the browser's choice. */
export function savedDevices(instanceId: string, bridge: VoiceBridge | undefined): { inputId: string; outputId: string; profile?: AudioProfile } {
  const profile = read(profileKey(instanceId));

  return {
    inputId: read(INPUT_KEY),
    outputId: read(OUTPUT_KEY),
    profile: !bridge?.device && isProfile(profile) ? profile : undefined,
  };
}

export function useSavedDevices(instanceId: string) {
  const [inputId, setInputId] = useStored(INPUT_KEY);
  const [outputId, setOutputId] = useStored(OUTPUT_KEY);
  const [profile, setProfile] = useStored(profileKey(instanceId));

  return { inputId, setInputId, outputId, setOutputId, profile, setProfile };
}

/** The microphones and speakers of this computer. Their names stay hidden until the page may use the microphone. */
export function useDeviceList() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const refresh = () => void navigator.mediaDevices?.enumerateDevices().then(setDevices).catch(() => undefined);

  useEffect(() => {
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);

    return () => navigator.mediaDevices?.removeEventListener("devicechange", refresh);
  }, []);

  const unlock = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    refresh();
  };

  return { devices, refresh, unlock, isLocked: devices.some(({ kind, label }) => kind === "audioinput" && !label) };
}

function useStored(key: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => read(key));

  return [value, (next) => {
    setValue(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // Private browsing may disable storage. The choice lasts until the page closes.
    }
  }];
}
