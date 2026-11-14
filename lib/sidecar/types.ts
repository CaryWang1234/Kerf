export interface SidecarParamDef {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  line: number;
}

export interface SidecarMesh {
  /** mm，xyz 交错 */
  positions: number[];
  indices: number[];
}

export interface SidecarReport {
  manifold: boolean;
  manifoldStatus: string;
  watertight: boolean;
  windingConsistent: boolean;
  minWallMm: number | null;
  volumeCm3: number;
  triangleCount: number;
  issues: string[];
}

export interface SidecarRepairResult {
  ok: boolean;
  error?: string;
  hint?: string;
  positions?: number[];
  indices?: number[];
  originalTriangleCount?: number;
  triangleCount?: number;
  before?: SidecarReport;
  after?: SidecarReport;
}

export interface SetupSlicers {
  ready: boolean;
  engineLabel: string;
  hint: string;
  engines: { id: string; label: string }[];
}

export interface SetupPrinter {
  configured: boolean;
  env: string;
  error: string;
  hint: string;
}

export interface SetupSource {
  id: string;
  label: string;
  env: string;
  hint: string;
  configured: boolean;
}

export interface SetupInfo {
  ok: boolean;
  slicers: SetupSlicers;
  printers: { bambu: SetupPrinter; moonraker: SetupPrinter };
  sources: SetupSource[];
}

export interface GcodeItem {
  filename: string;
  bytes: number;
  updatedAt: number;
}

export type QueueItemStatus = "waiting" | "printing" | "completed" | "cancelled" | "failed";

export interface QueueItem {
  id: string;
  kind: "bambu" | "moonraker";
  filename: string;
  status: QueueItemStatus;
  remotePath: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface QueueInfo {
  ok: boolean;
  items: QueueItem[];
  autoAdvance: boolean;
}

export interface RenderSuccess {
  ok: true;
  kernel: "scad";
  mesh: SidecarMesh;
  images: string[];
  imageWarning: string;
  report: SidecarReport;
  boundsMm: { min: [number, number, number]; max: [number, number, number] };
  durationMs: number;
  stderrTail: string;
  /** bom() 宏回显合并后的条目（需采购项） */
  bomItems: { name: string; qty: number }[];
}

export interface RenderFailure {
  ok: false;
  stage: string;
  error: string;
  stderrTail: string;
  hint: string;
}

export type SidecarRenderResult = RenderSuccess | RenderFailure;

export interface SidecarHealth {
  ok: boolean;
  service: string;
  version: string;
  python: string;
  openscad: {
    available: boolean;
    path: string | null;
    version: string | null;
  };
}

export interface DefaultModel {
  ok: boolean;
  name: string;
  source: string;
}

export interface SearchModelResult {
  id: string;
  source: string;
  kind: "model" | "fastener" | "history" | "notice";
  title: string;
  author: string;
  thumbUrl: string;
  pageUrl: string;
  meta: Record<string, unknown>;
}

export interface SearchSourceReport {
  id: string;
  ok: boolean;
  error: string;
  hint: string;
  count: number;
}

export interface SearchModelsResult {
  ok: boolean;
  query: string;
  results: SearchModelResult[];
  sources: SearchSourceReport[];
}

export interface FetchModelResult {
  ok: boolean;
  kind?: "model" | "history";
  source?: string;
  filename?: string;
  dataBase64?: string;
  text?: string;
  stage?: string;
  error?: string;
  hint?: string;
}

export interface BomRow {
  no: number;
  name: string;
  kind: "print" | "purchase";
  qty: number;
}

export interface GenerateBomResult {
  ok: boolean;
  rows?: BomRow[];
  count?: number;
  stage?: string;
  error?: string;
  hint?: string;
}

export interface SaveHistoryResult {
  ok: boolean;
  name?: string;
  path?: string;
  stage?: string;
  error?: string;
  hint?: string;
}
