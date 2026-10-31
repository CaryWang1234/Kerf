import type {
  DefaultModel,
  FetchModelResult,
  GenerateBomResult,
  SaveHistoryResult,
  SearchModelsResult,
  SidecarHealth,
  SidecarParamDef,
  SidecarRenderResult,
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

/** 导出走原生 fetch：返回的是文件流而非 JSON，直接触发浏览器下载 */
export async function downloadBomExport(input: {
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
