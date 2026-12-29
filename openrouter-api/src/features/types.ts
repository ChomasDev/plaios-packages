import type { ServerResponse } from "node:http";

export interface OpenRouterApiModel {
  id: string;
  name?: string;
  description?: string;
  contextLength?: number;
}

export type OpenRouterApiLogEvent =
  | { type: "listening"; url: string }
  | {
      type: "request.started";
      requestId: string;
      method: string;
      path: string;
    }
  | {
      type: "request.completed";
      requestId: string;
      method: string;
      path: string;
      status: number;
      durationMs: number;
    }
  | {
      type: "request.failed";
      requestId: string;
      method: string;
      path: string;
      error: string;
    }
  | { type: "stopped" };

export interface OpenRouterApiInputOptions {
  hostname?: string;
  port?: number;
  apiKey?: string;
  sessionId?: string;
  /** Single identity explicitly bound to a verified API key. */
  userId?: string;
  /** Host identity used only to restrict a different authenticated user to guest access. */
  ownerId?: string;
  models?: string | readonly (string | OpenRouterApiModel)[];
  corsOrigins?: "*" | string | readonly string[] | false;
  maxBodyBytes?: number;
  chatCompletionsPaths?: readonly string[];
  /** Enable OpenClaw model aliases, headers, and compatible HTTP response shapes. */
  openClawCompatibility?: boolean;
  /** Backend model metadata advertised to OpenClaw WebSocket chat clients. */
  backendModel?: string;
  backendProvider?: string;
  /** Logs lifecycle events by default unless `onLog` is provided. */
  log?: boolean;
  onLog?: (event: OpenRouterApiLogEvent) => void;
}

export interface ChatCompletionMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: unknown;
  name?: string;
  tool_call_id?: string;
  tool_calls?: unknown;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatCompletionMessage[];
  stream?: boolean;
  session_id?: string;
}

export interface ResponsesRequest {
  model: string;
  input: unknown;
  instructions?: string;
  stream?: boolean;
}

export interface ResponseContext {
  request: ChatCompletionRequest | ResponsesRequest;
  response: ServerResponse;
  completionId: string;
  created: number;
  outputs: { chunks: string[] }[];
  responded: boolean;
  format: "chat.completions" | "responses";
}

export interface ResolvedOpenRouterApiOptions
  extends Omit<
    OpenRouterApiInputOptions,
    "hostname" | "port" | "maxBodyBytes" | "chatCompletionsPaths" | "models" | "corsOrigins"
  > {
  hostname: string;
  port: number;
  maxBodyBytes: number;
  chatCompletionsPaths: readonly string[];
  corsOrigins?: "*" | readonly string[] | false;
}
