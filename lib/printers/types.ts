export type PrinterKind = "bambu" | "moonraker";

export type PrinterState = "offline" | "idle" | "printing" | "paused" | "error" | "unknown";

export interface PrinterStatus {
  state: PrinterState;
  progressPct: number | null;
  nozzleTempC: number | null;
  nozzleTargetC: number | null;
  bedTempC: number | null;
  bedTargetC: number | null;
  jobName: string | null;
  remainingMin: number | null;
}

export interface PrinterUpload {
  name: string;
  data: Uint8Array;
}

export interface PrinterAction {
  remotePath?: string;
}
