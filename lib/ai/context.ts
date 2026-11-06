import type { Assembly } from "../ir/types";
import { assemblyFingerprint, type WorkbenchSnapshot } from "../workbench";
import type { AiWorkspaceContext } from "./types";

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function sizeMm(assembly: Assembly): [number, number, number] | null {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const part of assembly.parts) {
    const bounds = part.canonicalMesh.boundsMm;
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], bounds.minMm[axis]);
      high[axis] = Math.max(high[axis], bounds.maxMm[axis]);
    }
  }
  if (!Number.isFinite(low[0]) || !Number.isFinite(high[0])) return null;
  return [round(high[0] - low[0]), round(high[1] - low[1]), round(high[2] - low[2])];
}

function triangles(assembly: Assembly): number {
  return assembly.parts.reduce((total, part) => total + part.canonicalMesh.triangleCount, 0);
}

/**
 * 把工作台状态压成一份小快照送给 AI：只留摘要字段，源码与网格一律不外传
 * （源码走 sync_workspace，网格由服务端自己存）。
 */
export function buildWorkbenchContext(snapshot: WorkbenchSnapshot): AiWorkspaceContext {
  const { assembly, origin, scad, bom, job, ui } = snapshot;
  const rows = bom?.rows ?? [];
  // 切页之后打印页的 ui 会被清空，排盘/切片结果还在工作台里；但零件变了就不算数
  const freshJob =
    job && assembly && job.fingerprint === assemblyFingerprint(assembly) ? job : null;
  return {
    page: ui?.page ?? (assembly ? (origin ?? "unknown") : "empty"),
    origin,
    modelName: scad?.modelName ?? assembly?.name ?? null,
    phase: ui?.phase ?? null,
    renderError: ui?.renderError ?? null,
    issues: ui?.issues ?? [],
    assembly: assembly
      ? {
          name: assembly.name,
          parts: assembly.parts.length,
          instances: assembly.instances.length,
          sizeMm: sizeMm(assembly),
          triangles: triangles(assembly),
        }
      : null,
    params: ui?.params ?? (scad ? Object.entries(scad.values).map(([name, value]) => ({ name, value })) : []),
    bom: rows.length
      ? {
          printable: rows
            .filter((row) => row.kind === "print")
            .map((row) => ({ name: row.name, qty: row.qty })),
          purchased: rows
            .filter((row) => row.kind === "purchase")
            .map((row) => ({ name: row.name, qty: row.qty })),
        }
      : null,
    plate: freshJob?.plate?.ok
      ? { count: freshJob.plate.count, bedMm: freshJob.plate.bedMm }
      : (ui?.plate ?? null),
    slice: freshJob?.slice
      ? freshJob.slice.ok
        ? {
            ok: true,
            file: freshJob.slice.filename,
            path: freshJob.slice.gcodePath,
            printTime: freshJob.slice.printTime,
          }
        : { ok: false, error: freshJob.slice.error }
      : (ui?.slice ?? null),
    printers: ui?.printers ?? null,
    slicer: ui?.slicer ?? null,
    updatedAt: Date.now(),
  };
}

/** 快照是否值得再发一次：与上一份比，忽略 updatedAt */
export function contextFingerprint(context: AiWorkspaceContext): string {
  const { updatedAt: _ignored, ...rest } = context;
  return JSON.stringify(rest);
}
