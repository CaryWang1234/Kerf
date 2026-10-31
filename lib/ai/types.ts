export interface AiModel {
  id: string;
  label: string;
  provider: string;
  baseUrl: string;
  model: string;
  available: boolean;
  needsKey: boolean;
  hasKey: boolean;
  tools?: boolean | null;
}

export interface AiProvider {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
}

export interface AiModelTest {
  ok: boolean;
  message: string;
  hint?: string;
  latencyMs?: number;
  models?: string[];
}

export interface AiSettings {
  model: string;
  approvalMode: "auto" | "manual";
  providers: AiProvider[];
  custom: {
    label: string;
    baseUrl: string;
    model: string;
    hasKey: boolean;
  };
}

export interface AiSessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  approvalMode: "auto" | "manual";
  model: string;
  preview?: string;
  messageCount?: number;
}

export type AiTodoStatus = "pending" | "in_progress" | "done" | "blocked";

export interface AiTodo {
  id: string;
  content: string;
  status: AiTodoStatus;
}

export type AiToolStatus = "pending" | "running" | "ok" | "error" | "denied" | "cancelled";

export interface AiToolCall {
  id: string;
  toolCallId?: string;
  name: string;
  label?: string;
  group?: string;
  round?: number;
  arguments?: Record<string, unknown>;
  argumentsRaw?: string;
  argumentError?: string;
  status: AiToolStatus;
  result?: Record<string, unknown>;
  summary?: string;
}

export interface AiMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  toolCalls?: AiToolCall[];
  createdAt: number;
}

export interface AiRenderSummary {
  ok: boolean;
  sizeMm?: number[];
  triangleCount?: number;
  manifold?: boolean;
  watertight?: boolean;
  minWallMm?: number | null;
  volumeCm3?: number;
  issues?: string[];
  error?: string;
  hint?: string;
}

export interface AiParam {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  line: number;
}

export interface AiWorkspace {
  modelName: string;
  source: string;
  params: AiParam[];
  values: Record<string, number>;
  render: AiRenderSummary | null;
  plate: Record<string, unknown> | null;
  meshVersion: number;
}

export interface AiSessionData {
  session: AiSessionSummary;
  workspace: AiWorkspace;
  messages: AiMessage[];
  todos: AiTodo[];
}

export interface AiEvent {
  type: string;
  [key: string]: unknown;
}
