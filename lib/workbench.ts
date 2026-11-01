import { useEffect, useRef, useSyncExternalStore } from "react";
import type { AiUiState } from "./ai/types";
import type { Assembly } from "./ir/types";
import type { BomRow } from "./sidecar/types";

export type WorkbenchOrigin = "import" | "model" | "demo";

export interface WorkbenchScad {
  modelName: string;
  source: string;
  values: Record<string, number>;
}

export interface WorkbenchBom {
  title: string;
  rows: BomRow[];
  images: string[];
}

export interface WorkbenchSnapshot {
  assembly: Assembly | null;
  origin: WorkbenchOrigin | null;
  scad: WorkbenchScad | null;
  bom: WorkbenchBom | null;
  /** 当前页面自己的状态（阶段、切片、打印机…），供 AI 快照读取 */
  ui: AiUiState | null;
}

const SERVER_SNAPSHOT: WorkbenchSnapshot = {
  assembly: null,
  origin: null,
  scad: null,
  bom: null,
  ui: null,
};
let snapshot: WorkbenchSnapshot = SERVER_SNAPSHOT;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function getWorkbench(): WorkbenchSnapshot {
  return snapshot;
}

export function setWorkbenchAssembly(
  assembly: Assembly | null,
  origin: WorkbenchOrigin | null = null,
): void {
  snapshot = { ...snapshot, assembly, origin: assembly ? origin : null };
  emit();
}

export function setWorkbenchScad(scad: WorkbenchScad | null): void {
  snapshot = { ...snapshot, scad };
  emit();
}

export function setWorkbenchBom(bom: WorkbenchBom | null): void {
  snapshot = { ...snapshot, bom };
  emit();
}

/** 整页替换式写入：每个页面自己拥有 ui 快照，避免带着上一页的切片状态。 */
export function setWorkbenchUi(ui: AiUiState | null): void {
  snapshot = { ...snapshot, ui };
  emit();
}

/** 页面在挂载期间发布自己的状态；卸载即清空。 */
export function useWorkbenchUi(ui: AiUiState): void {
  const latest = useRef(ui);
  latest.current = ui;
  const key = JSON.stringify(ui);
  useEffect(() => {
    setWorkbenchUi(latest.current);
    return () => setWorkbenchUi(null);
  }, [key]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWorkbench(): WorkbenchSnapshot {
  return useSyncExternalStore(subscribe, getWorkbench, () => SERVER_SNAPSHOT);
}

export const ORIGIN_LABELS: Record<WorkbenchOrigin, string> = {
  import: "导入",
  model: "建模",
  demo: "示例",
};
