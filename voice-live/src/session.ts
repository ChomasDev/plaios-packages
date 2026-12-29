import type { CapabilityFailure, CapabilityResult } from "@plaios/core/domain";
import type { AgentRequest } from "./agent-tool.js";
import type { WindowRequest } from "./window-tool.js";

const SDP_LIMIT = 65_536;

/** Audio and the events data channel are the only media negotiated by this input. */
export function validSdp(value: unknown): value is string {
  return typeof value === "string" && value.length <= SDP_LIMIT && /^v=0\r?\n/.test(value)
    && !value.includes("\0") && !/^m=(?!audio |application )/im.test(value);
}

export const profiles = {
  iphone: "iPhone",
  "rayban-meta": "Ray-Ban Meta via iPhone",
  "even-g2": "Even G2 via iPhone",
} as const;

export type AudioProfile = keyof typeof profiles;

export function isProfile(value: unknown): value is AudioProfile {
  return typeof value === "string" && Object.hasOwn(profiles, value);
}

export interface LiveResult {
  answer: string;
  calls: string[];
  /** For the browser to carry out: only it can open windows. */
  windows?: WindowRequest[];
  /** Also for the browser: the agent runs on its page. */
  agent?: AgentRequest;
  approval?: CapabilityFailure;
}

export interface VoiceBridge {
  configured: boolean;
  personal: boolean;
  model: string;
  voice: string;
  profile?: string;
  language?: string;
  device?: string;
  room?: string;
  /** `apps` are the titles of what the browser can open in a window during the call. `agents`: it can start one too. */
  createSession(profile?: AudioProfile | null, apps?: readonly string[], agents?: boolean): Promise<{ clientSecret: string; sessionKey: string }>;
  connectLive(sdp: string, profile?: AudioProfile | null, apps?: readonly string[], agents?: boolean): Promise<{ sdp: string; sessionKey: string }>;
  delegate(key: string, turn: number, id: string): Promise<LiveResult>;
  cancel(key: string, turn: number): Promise<null>;
  remember(key: string, role: "user" | "assistant", text: string, turn: number): Promise<null>;
  callTool(key: string, turn: number, name: string, args: unknown): Promise<CapabilityResult>;
  endSession(key: string): Promise<null>;
}
