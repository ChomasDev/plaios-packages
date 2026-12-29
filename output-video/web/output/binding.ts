import type { DisplayBinding } from "../../src/index.js";

export const profiles = [
  { title: "Mac · chat", name: "Mac", channel: "web", device: "mac", shared: false },
  { title: "Mac · desktop", name: "Mac", channel: "desktop", device: "mac", shared: false },
  { title: "Echo → TV", name: "TV del salotto", channel: "voice-echo", device: "", shared: true },
  { title: "iPhone", name: "iPhone", channel: "voice-live", device: "iphone", shared: false },
  { title: "Ray-Ban → iPhone", name: "iPhone · Ray-Ban", channel: "voice-live", device: "rayban-meta", shared: false },
  { title: "Even G2 → iPhone", name: "iPhone · Even G2", channel: "voice-live", device: "even-g2", shared: false },
  { title: "Personalizzato", name: "", channel: "", device: "", shared: false },
] as const;

export function makeBinding(index: number): DisplayBinding {
  const { name, channel, device, shared } = profiles[index] ?? profiles[0];

  return { name, channel, device, shared };
}

export function cleanBinding(input: DisplayBinding): DisplayBinding {
  const device = input.device?.trim();
  const room = input.room?.trim();

  return {
    name: input.name.trim(),
    channel: input.channel.trim(),
    ...(device ? { device } : {}),
    ...(room ? { room } : {}),
    shared: input.shared,
  };
}

export function overlaps(a: DisplayBinding, b: DisplayBinding): boolean {
  return a.channel === b.channel && a.shared === b.shared
    && (!a.device || !b.device || a.device === b.device)
    && (!a.room || !b.room || a.room === b.room);
}

export function routeLabel(binding: DisplayBinding): string {
  return [binding.channel, binding.device, binding.room].filter(Boolean).join(" / ");
}
