import { useSyncExternalStore } from "react";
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
}

const SERVER_SNAPSHOT: WorkbenchSnapshot = { assembly: null, origin: null, scad: null, bom: null };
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
