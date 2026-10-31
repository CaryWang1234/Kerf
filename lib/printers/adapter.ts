import { SIDECAR_BASE_URL } from "@/lib/sidecar/client";
import type { PrinterAction, PrinterKind, PrinterState, PrinterStatus, PrinterUpload } from "./types";

/**
 * 打印机适配器接口（CLAUDE.md §8.2：UI 不得直接 fetch 打印机，必须走这一层）。
 * P1/P2 的传输统一交给 Python sidecar，凭据不会进入浏览器。
 */
export interface PrinterAdapter {
  id: string;
  name: string;
  kind: PrinterKind;
  getStatus(): Promise<PrinterStatus>;
  uploadFile(file: PrinterUpload): Promise<{ remotePath: string }>;
  startPrint(remotePath: string): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  cancel(): Promise<void>;
  subscribeStatus(listener: (status: PrinterStatus) => void): () => void;
}

export class PrinterError extends Error {
  readonly hint: string;
  readonly configured: boolean;

  constructor(message: string, hint = "", configured = true) {
    super(message);
    this.name = "PrinterError";
    this.hint = hint;
    this.configured = configured;
  }
}

interface StatusPayload {
  ok: boolean;
  configured?: boolean;
  status?: Partial<PrinterStatus>;
  error?: string;
  hint?: string;
}

const STATUS_VALUES: readonly PrinterState[] = [
  "offline",
  "idle",
  "printing",
  "paused",
  "error",
  "unknown",
];

export class SidecarPrinterAdapter implements PrinterAdapter {
  readonly id: string;
  readonly name: string;
  readonly kind: PrinterKind;

  constructor(kind: PrinterKind, name: string) {
    this.kind = kind;
    this.id = kind;
    this.name = name;
  }

  async getStatus(): Promise<PrinterStatus> {
    const payload = await this.get<StatusPayload>(`/api/printers/${this.kind}/status`);
    if (!payload.ok || !payload.status) {
      throw new PrinterError(
        payload.error ?? "打印机不可用",
        payload.hint ?? "",
        payload.configured ?? false,
      );
    }
    return normalizeStatus(payload.status);
  }

  async uploadFile(file: PrinterUpload): Promise<{ remotePath: string }> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(file.data)]), file.name);
    const response = await fetch(`${SIDECAR_BASE_URL}/api/printers/${this.kind}/upload`, {
      method: "POST",
      body: form,
    });
    const payload = (await response.json()) as {
      ok: boolean;
      remotePath?: string;
      result?: { remotePath?: string };
      error?: string;
      hint?: string;
      configured?: boolean;
    };
    if (!response.ok || !payload.ok) {
      throw new PrinterError(payload.error ?? "上传失败", payload.hint ?? "", payload.configured ?? true);
    }
    return { remotePath: payload.remotePath ?? payload.result?.remotePath ?? file.name };
  }

  async startPrint(remotePath: string): Promise<void> {
    await this.post(`/api/printers/${this.kind}/action/start`, { remotePath });
  }

  async pause(): Promise<void> {
    await this.post(`/api/printers/${this.kind}/action/pause`, {});
  }

  async resume(): Promise<void> {
    await this.post(`/api/printers/${this.kind}/action/resume`, {});
  }

  async cancel(): Promise<void> {
    const action = this.kind === "bambu" ? "stop" : "cancel";
    await this.post(`/api/printers/${this.kind}/action/${action}`, {});
  }

  subscribeStatus(listener: (status: PrinterStatus) => void): () => void {
    let stopped = false;
    const poll = async () => {
      if (stopped) return;
      try {
        listener(await this.getStatus());
      } catch (error) {
        if (error instanceof PrinterError) {
          listener(offlineStatus());
        }
      }
    };
    void poll();
    const timer = setInterval(poll, 5_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  private async get<T>(path: string): Promise<T> {
    const response = await fetch(`${SIDECAR_BASE_URL}${path}`);
    if (!response.ok) {
      throw new PrinterError(`sidecar HTTP ${response.status}`, "检查 sidecar 是否运行");
    }
    return (await response.json()) as T;
  }

  private async post(path: string, body: PrinterAction): Promise<void> {
    const response = await fetch(`${SIDECAR_BASE_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json()) as {
      ok: boolean;
      error?: string;
      hint?: string;
      configured?: boolean;
    };
    if (!response.ok || !payload.ok) {
      throw new PrinterError(payload.error ?? "打印动作失败", payload.hint ?? "", payload.configured ?? true);
    }
  }
}

export function createBambuAdapter(): PrinterAdapter {
  return new SidecarPrinterAdapter("bambu", "Bambu Lab（官方 SDK）");
}

export function createMoonrakerAdapter(): PrinterAdapter {
  return new SidecarPrinterAdapter("moonraker", "Moonraker（Klipper）");
}

export function offlineStatus(): PrinterStatus {
  return {
    state: "offline",
    progressPct: null,
    nozzleTempC: null,
    nozzleTargetC: null,
    bedTempC: null,
    bedTargetC: null,
    jobName: null,
    remainingMin: null,
  };
}

function normalizeStatus(payload: Partial<PrinterStatus>): PrinterStatus {
  const state = STATUS_VALUES.includes(payload.state as PrinterState)
    ? (payload.state as PrinterState)
    : "unknown";
  return {
    state,
    progressPct: numberOrNull(payload.progressPct),
    nozzleTempC: numberOrNull(payload.nozzleTempC),
    nozzleTargetC: numberOrNull(payload.nozzleTargetC),
    bedTempC: numberOrNull(payload.bedTempC),
    bedTargetC: numberOrNull(payload.bedTargetC),
    jobName: typeof payload.jobName === "string" ? payload.jobName : null,
    remainingMin: numberOrNull(payload.remainingMin),
  };
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
