import type { ProjectEntry, ProjectRecord } from "@/lib/project/codec";
import type {
  DefaultModel,
  FetchModelResult,
  GcodeItem,
  GenerateBomResult,
  QueueInfo,
  QueueItem,
  SaveHistoryResult,
  SearchModelsResult,
  SetupInfo,
  SidecarHealth,
  SidecarParamDef,
  SidecarRenderResult,
  SidecarRepairResult,
} from "./types";

// 桌面安装包构建时注入空字符串，让所有请求走同源（FastAPI 同时托管前端与 API）；开发态回落到 8765。
const SIDECAR_URL = process.env.NEXT_PUBLIC_SIDECAR_URL ?? "http://127.0.0.1:8765";

export const SIDECAR_BASE_URL = SIDECAR_URL;

const SIDECAR_LABEL = SIDECAR_URL || "本地服务";

export class SidecarError extends Error {
  readonly hint: string;

  constructor(message: string, hint = "") {
    super(message);
    this.name = "SidecarError";
    this.hint = hint;
  }
}

async function request<T>(path: string, init?: RequestInit, timeoutMs = 180_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${SIDECAR_URL}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) {
      throw new SidecarError(`sidecar 返回 HTTP ${response.status}`, `检查 ${SIDECAR_LABEL}`);
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof SidecarError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new SidecarError("sidecar 请求超时", "检查渲染是否卡住");
    }
    throw new SidecarError(
      `无法连接 sidecar（${SIDECAR_LABEL}）`,
      "在项目根目录运行 pnpm sidecar",
    );
  } finally {
    clearTimeout(timer);
  }
}

export function getHealth(): Promise<SidecarHealth> {
  return request<SidecarHealth>("/api/health", { method: "GET" }, 5_000);
}

export function getSetup(): Promise<SetupInfo> {
  return request<SetupInfo>("/api/setup", { method: "GET" }, 30_000);
}

export async function getGcodeHistory(): Promise<GcodeItem[]> {
  const payload = await request<{ ok: boolean; items: GcodeItem[] }>(
    "/api/gcode",
    { method: "GET" },
    10_000,
  );
  return payload.items ?? [];
}

export function getDefaultModel(): Promise<DefaultModel> {
  return request<DefaultModel>("/api/model/default", { method: "GET" }, 10_000);
}

export async function getModel(name: string): Promise<DefaultModel> {
  const payload = await request<DefaultModel>(
    `/api/model/${encodeURIComponent(name)}`,
    { method: "GET" },
    10_000,
  );
  if (!payload.ok) throw new SidecarError(`模型不存在：${name}`, "检查 server/examples 目录");
  return payload;
}

export async function getParams(source: string): Promise<SidecarParamDef[]> {
  const payload = await request<{ ok: boolean; params: SidecarParamDef[] }>("/api/params", {
    method: "POST",
    body: JSON.stringify({ source }),
  });
  return payload.params;
}

export function renderModel(input: {
  source: string;
  params: Record<string, number>;
  withImages?: boolean;
}): Promise<SidecarRenderResult> {
  return request<SidecarRenderResult>("/api/render", {
    method: "POST",
    body: JSON.stringify({
      source: input.source,
      params: input.params,
      with_images: input.withImages ?? false,
    }),
  });
}

export function repairMesh(input: {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}): Promise<SidecarRepairResult> {
  return request<SidecarRepairResult>("/api/repair", {
    method: "POST",
    body: JSON.stringify({
      positions: Array.from(input.positions),
      indices: Array.from(input.indices),
    }),
  });
}

/** G-code 下载直链（切片输出目录内，服务端防穿越） */
export function gcodeDownloadUrl(filename: string): string {
  return `${SIDECAR_URL}/api/gcode/${encodeURIComponent(filename)}`;
}

export function getQueue(): Promise<QueueInfo> {
  return request<QueueInfo>("/api/queue", { method: "GET" }, 30_000);
}

/** 队列动作的 ok:false 都带人话 error，统一抛成 SidecarError */
async function queueAction<T extends { ok: boolean; error?: string | null }>(
  path: string,
  body?: unknown,
  method = "POST",
): Promise<T> {
  const payload = await request<T>(
    path,
    { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
    60_000,
  );
  if (!payload.ok) throw new SidecarError(payload.error ?? "队列操作失败");
  return payload;
}

export async function addQueueItem(kind: QueueItem["kind"], filename: string): Promise<QueueItem> {
  const payload = await queueAction<{ ok: boolean; error?: string; item: QueueItem }>("/api/queue", {
    kind,
    filename,
  });
  return payload.item;
}

export async function removeQueueItem(id: string): Promise<void> {
  await queueAction(`/api/queue/${encodeURIComponent(id)}`, undefined, "DELETE");
}

export async function reorderQueue(orderedIds: string[]): Promise<void> {
  await queueAction("/api/queue/reorder", { orderedIds });
}

export async function startQueueItem(id: string): Promise<QueueItem> {
  const payload = await queueAction<{ ok: boolean; error?: string | null; item: QueueItem }>(
    `/api/queue/${encodeURIComponent(id)}/start`,
  );
  return payload.item;
}

export async function cancelQueueItem(id: string): Promise<void> {
  await queueAction(`/api/queue/${encodeURIComponent(id)}/cancel`);
}

export async function setQueueAutoAdvance(enabled: boolean): Promise<void> {
  await queueAction("/api/queue/auto-advance", { enabled });
}

export function searchModels(input: {
  query: string;
  sources?: string[];
  limit?: number;
}): Promise<SearchModelsResult> {
  const params = new URLSearchParams({ q: input.query });
  if (input.sources?.length) params.set("sources", input.sources.join(","));
  if (input.limit) params.set("limit", String(input.limit));
  return request<SearchModelsResult>(`/api/models/search?${params.toString()}`, { method: "GET" }, 20_000);
}

export function fetchModel(input: {
  source: string;
  id: string;
  kind?: string;
}): Promise<FetchModelResult> {
  return request<FetchModelResult>("/api/models/fetch", {
    method: "POST",
    body: JSON.stringify({ source: input.source, id: input.id, kind: input.kind ?? "model" }),
  });
}

export function generateBom(input: {
  parts: { name: string; qty: number }[];
  purchased: { name: string; qty: number }[];
  includePurchased?: boolean;
}): Promise<GenerateBomResult> {
  return request<GenerateBomResult>("/api/bom", {
    method: "POST",
    body: JSON.stringify({
      parts: input.parts,
      purchased: input.purchased,
      includePurchased: input.includePurchased ?? true,
    }),
  });
}

export function saveHistory(input: { name: string; source: string }): Promise<SaveHistoryResult> {
  return request<SaveHistoryResult>("/api/history", {
    method: "POST",
    body: JSON.stringify({ name: input.name, source: input.source }),
  });
}

export async function getProjects(): Promise<ProjectEntry[]> {
  const payload = await request<{ ok: boolean; projects: ProjectEntry[] }>(
    "/api/projects",
    { method: "GET" },
    10_000,
  );
  return payload.projects ?? [];
}

export async function getLastProject(): Promise<ProjectRecord | null> {
  const payload = await request<{ ok: boolean; project: ProjectRecord | null }>(
    "/api/projects/last",
    { method: "GET" },
    60_000,
  );
  return payload.project ?? null;
}

export async function getProject(id: string): Promise<ProjectRecord> {
  const payload = await request<{ ok: boolean; project: ProjectRecord }>(
    `/api/projects/${encodeURIComponent(id)}`,
    { method: "GET" },
    60_000,
  );
  if (!payload.project) throw new SidecarError("项目不存在", "检查 data/projects");
  return payload.project;
}

export async function saveProject(project: {
  id: string;
  name: string;
  origin: string | null;
  data: unknown;
}): Promise<ProjectEntry> {
  const payload = await request<{ ok: boolean; project: ProjectEntry }>(
    "/api/projects",
    { method: "POST", body: JSON.stringify({ project }) },
    120_000,
  );
  return payload.project;
}

/** 关窗/整页刷新时用 beacon 兜底：普通 fetch 会在文档卸载时被取消 */
export function saveProjectBeacon(project: {
  id: string;
  name: string;
  origin: string | null;
  data: unknown;
}): boolean {
  if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return false;
  const body = new Blob([JSON.stringify({ project })], { type: "application/json" });
  return navigator.sendBeacon(`${SIDECAR_URL}/api/projects`, body);
}

export async function deleteProject(id: string): Promise<void> {
  await request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** 导出走原生 fetch：返回的是文件流而非 JSON，直接触发浏览器下载 */export async function downloadBomExport(input: {
  format: "csv" | "xlsx";
  rows: { no: number; name: string; kind: string; qty: number }[];
  title: string;
}): Promise<void> {
  const response = await fetch(`${SIDECAR_URL}/api/bom/export`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new SidecarError(`sidecar 返回 HTTP ${response.status}`, `检查 ${SIDECAR_LABEL}`);
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  const filename = match ? decodeURIComponent(match[1]) : `bom.${input.format}`;
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
