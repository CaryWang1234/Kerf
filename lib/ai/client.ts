import { SIDECAR_BASE_URL } from "../sidecar/client";
import type { CommandRow } from "../commands/catalog";
import type {
  AiEvent,
  AiModel,
  AiModelTest,
  AiSessionData,
  AiSessionSummary,
  AiSettings,
  AiWorkspace,
  AiWorkspaceContext,
} from "./types";

export class AiError extends Error {
  readonly hint: string;

  constructor(message: string, hint = "") {
    super(message);
    this.name = "AiError";
    this.hint = hint;
  }
}

async function request<T>(path: string, init?: RequestInit, timeoutMs = 30_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${SIDECAR_BASE_URL}${path}`, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    if (!response.ok) {
      throw new AiError(`sidecar 返回 HTTP ${response.status}`, "确认 sidecar 已启动");
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new AiError("AI 请求超时", "检查 sidecar 与模型端点");
    }
    throw new AiError("无法连接 AI sidecar", "在项目根目录运行 pnpm sidecar，或启动打包的 sidecar");
  } finally {
    clearTimeout(timer);
  }
}

export async function getCommands(): Promise<CommandRow[]> {
  const payload = await request<{ ok: boolean; commands: CommandRow[] }>(
    "/api/commands",
    undefined,
    5_000,
  );
  return payload.commands ?? [];
}

export async function getAiModels(): Promise<AiModel[]> {
  const payload = await request<{ ok: boolean; models: AiModel[] }>("/api/ai/models", undefined, 10_000);
  return payload.models ?? [];
}

export async function getAiSettings(): Promise<AiSettings> {
  const payload = await request<{ ok: boolean; settings: AiSettings }>("/api/ai/settings", undefined, 10_000);
  return payload.settings;
}

export async function updateAiSettings(patch: {
  model?: string;
  approvalMode?: "auto" | "manual";
  providers?: Array<{
    id?: string;
    label: string;
    baseUrl: string;
    model: string;
    apiKey?: string;
  }>;
}): Promise<AiSettings> {
  const payload = await request<{ ok: boolean; settings: AiSettings }>("/api/ai/settings", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
  return payload.settings;
}

export async function testAiModel(modelId: string): Promise<AiModelTest> {
  return request<AiModelTest>("/api/ai/models/test", {
    method: "POST",
    body: JSON.stringify({ modelId }),
  });
}

export async function listAiSessions(): Promise<AiSessionSummary[]> {
  const payload = await request<{ ok: boolean; sessions: AiSessionSummary[] }>("/api/ai/sessions");
  return payload.sessions ?? [];
}

export function createAiSession(title = "新对话"): Promise<AiSessionData> {
  return request<AiSessionData>("/api/ai/sessions", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
}

export function getAiSession(sessionId: string): Promise<AiSessionData> {
  return request<AiSessionData>(`/api/ai/sessions/${encodeURIComponent(sessionId)}`);
}

export function patchAiSession(
  sessionId: string,
  patch: { title?: string; approvalMode?: "auto" | "manual"; model?: string },
): Promise<{ ok: boolean; session: AiSessionSummary }> {
  return request<{ ok: boolean; session: AiSessionSummary }>(
    `/api/ai/sessions/${encodeURIComponent(sessionId)}`,
    { method: "PATCH", body: JSON.stringify(patch) },
  );
}

export function deleteAiSession(sessionId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/ai/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
}

export function updateAiWorkspace(
  sessionId: string,
  input: { source?: string; values?: Record<string, number>; modelName?: string; render?: boolean },
): Promise<{ ok: boolean; workspace: AiWorkspace; result?: Record<string, unknown> }> {
  return request<{ ok: boolean; workspace: AiWorkspace; result?: Record<string, unknown> }>(
    `/api/ai/sessions/${encodeURIComponent(sessionId)}/workspace`,
    { method: "POST", body: JSON.stringify(input) },
    180_000,
  );
}

/** 工作台快照注入：页面状态变了就推一次，下一轮对话模型就能看见 */
export function updateAiContext(
  sessionId: string,
  context: AiWorkspaceContext,
): Promise<{ ok: boolean; context?: AiWorkspaceContext; error?: string }> {
  return request<{ ok: boolean; context?: AiWorkspaceContext; error?: string }>(
    `/api/ai/sessions/${encodeURIComponent(sessionId)}/context`,
    { method: "POST", body: JSON.stringify({ context }) },
    10_000,
  );
}

export function cancelAiChat(sessionId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/ai/sessions/${encodeURIComponent(sessionId)}/cancel`, {
    method: "POST",
    body: "{}",
  });
}

export function decideAiApproval(callId: string, decision: "approve" | "deny"): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/approvals/${encodeURIComponent(callId)}`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}

function frames(buffer: string): { ready: string[]; rest: string } {
  const ready: string[] = [];
  let rest = buffer;
  for (;;) {
    const match = rest.match(/\r?\n\r?\n/);
    if (!match || match.index === undefined) break;
    ready.push(rest.slice(0, match.index));
    rest = rest.slice(match.index + match[0].length);
  }
  return { ready, rest };
}

function parseFrame(raw: string): AiEvent | null {
  const data = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("");
  if (!data || data === "[DONE]") return null;
  try {
    return JSON.parse(data) as AiEvent;
  } catch {
    return null;
  }
}

export async function* streamAiChat(
  sessionId: string,
  input: {
    message: string;
    model?: string;
    approvalMode?: "auto" | "manual";
    taskMode?: boolean;
  },
  signal?: AbortSignal,
): AsyncGenerator<AiEvent> {
  const response = await fetch(
    `${SIDECAR_BASE_URL}/api/ai/sessions/${encodeURIComponent(sessionId)}/chat`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      signal,
      cache: "no-store",
    },
  );
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new AiError(`AI 请求失败：HTTP ${response.status}`, body.slice(0, 200));
  }
  if (!response.body) throw new AiError("sidecar 没有返回事件流");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = frames(buffer);
      buffer = parsed.rest;
      for (const raw of parsed.ready) {
        const event = parseFrame(raw);
        if (event) yield event;
      }
    }
    buffer += decoder.decode();
    const tail = parseFrame(buffer);
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}
