"use client";

import { useMemo, useState } from "react";
import {
  computeBoundsMm,
  computeVolumeCm3,
  partBottomZMm,
  partSizeMm,
  removeAssemblyPart,
  rotateAssemblyPart,
  scaleAssemblyPart,
  seatPartOnBed,
  type RotateAxis,
} from "@/lib/importers/common";
import { downloadAssemblyStl } from "@/lib/export/stl";
import { repairMesh } from "@/lib/sidecar/client";
import { reportToPrintability } from "@/lib/sidecar/report";
import {
  applyWorkbenchEdit,
  getUndoDepth,
  undoWorkbenchEdit,
  useWorkbench,
} from "@/lib/workbench";

const QUICK_FACTORS = [0.1, 10, 100] as const;
/** 底部已经贴上床面的容差：float32 平移后仍可能有 1e-7 级的残差 */
const SEAT_TOLERANCE_MM = 1e-6;

function edgeOf(size: readonly number[], index: number): string {
  return size[index].toFixed(size[index] >= 10 ? 1 : 3);
}

/**
 * 当前零件的小工具条。挂在 DevShell 上而不是某个页面里：
 * 零件是三个页面共享的状态，工具入口跟着页面走就会再犯一次「切页丢状态」。
 */
export default function PartTools() {
  const workbench = useWorkbench();
  const assembly = workbench.assembly;
  const [open, setOpen] = useState(false);
  const [pickedPartId, setPickedPartId] = useState<string | null>(null);
  const [targetMm, setTargetMm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [repairNote, setRepairNote] = useState<string | null>(null);

  const part = useMemo(() => {
    if (!assembly) return null;
    return assembly.parts.find((candidate) => candidate.id === pickedPartId) ?? assembly.parts[0];
  }, [assembly, pickedPartId]);

  if (!assembly || !part) return null;

  const size = partSizeMm(part);
  const longest = Math.max(...size);
  const bottomZ = partBottomZMm(part);
  const seated = Math.abs(bottomZ) < SEAT_TOLERANCE_MM;
  const parsed = targetMm.trim() === "" ? Number.NaN : Number(targetMm);
  const factor = Number.isFinite(parsed) && parsed > 0 ? parsed / longest : Number.NaN;

  function apply(nextFactor: number) {
    if (!assembly || !part) return;
    if (!Number.isFinite(nextFactor) || nextFactor <= 0) {
      setError("填一个大于 0 的目标边长（mm）");
      return;
    }
    try {
      // 缩放不改来源：origin 保持 import/model，只换装配内容；走可撤销编辑入口
      applyWorkbenchEdit(scaleAssemblyPart(assembly, part.id, nextFactor), workbench.origin);
      setError(null);
      setTargetMm("");
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "缩放失败");
    }
  }

  function seatOnBed() {
    if (!assembly || !part) return;
    try {
      applyWorkbenchEdit(seatPartOnBed(assembly, part.id), workbench.origin);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "垫底失败");
    }
  }

  function rotate(axis: RotateAxis, degrees: number) {
    if (!assembly || !part) return;
    try {
      applyWorkbenchEdit(rotateAssemblyPart(assembly, part.id, axis, degrees), workbench.origin);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "旋转失败");
    }
  }

  function undo() {
    if (undoWorkbenchEdit()) {
      setError(null);
      setRepairNote(null);
    }
  }

  function removePart() {
    if (!assembly || !part) return;
    try {
      applyWorkbenchEdit(removeAssemblyPart(assembly, part.id), workbench.origin);
      setPickedPartId(null);
      setError(null);
      setRepairNote(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "移除失败");
    }
  }

  async function repair() {
    if (!assembly || !part || repairing) return;
    setRepairing(true);
    setError(null);
    setRepairNote(null);
    try {
      const result = await repairMesh({
        positions: part.canonicalMesh.positions,
        indices: part.canonicalMesh.indices,
      });
      if (!result.ok || !result.positions || !result.indices || !result.after) {
        setError(result.error ?? "修复失败");
        return;
      }
      const after = result.after;
      const mesh = {
        positions: Float32Array.from(result.positions),
        indices: Uint32Array.from(result.indices),
      };
      const next = {
        ...assembly,
        parts: assembly.parts.map((candidate) =>
          candidate.id === part.id
            ? {
                ...candidate,
                canonicalMesh: {
                  ...candidate.canonicalMesh,
                  positions: mesh.positions,
                  indices: mesh.indices,
                  triangleCount: mesh.indices.length / 3,
                  boundsMm: computeBoundsMm(mesh),
                },
                volumeCm3: computeVolumeCm3(mesh),
                printability: reportToPrintability(after),
                provenance: {
                  ...candidate.provenance,
                  lineage: [
                    ...candidate.provenance.lineage,
                    `repair:${result.originalTriangleCount ?? 0}:${result.triangleCount ?? 0}`,
                  ],
                },
              }
            : candidate,
        ),
      };
      applyWorkbenchEdit(next, workbench.origin);
      const fixed = result.before && !result.before.watertight && result.after.watertight;
      setRepairNote(
        `修复完成：${(result.originalTriangleCount ?? 0).toLocaleString()} → ${(result.triangleCount ?? 0).toLocaleString()} 面${
          fixed ? "，已补洞并统一法线" : result.after.watertight ? "，网格水密" : "，仍有开放边"
        }`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "修复失败");
    } finally {
      setRepairing(false);
    }
  }

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="relative"
    >
      <summary className="kerf-mono flex h-8 cursor-pointer list-none select-none items-center gap-1.5 rounded-kerf-md border border-kerf-line bg-kerf-card px-2.5 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:text-kerf-fg active:scale-[.98] active:duration-[90ms] [&::-webkit-details-marker]:hidden">
        零件
        <span className="text-kerf-faint">{edgeOf(size, 0)}×{edgeOf(size, 1)}×{edgeOf(size, 2)}</span>
      </summary>

      {open ? (
        <div className="absolute right-0 top-10 z-50 w-[268px] rounded-kerf-lg border border-kerf-line bg-kerf-card p-3 shadow-xl shadow-black/30">
          {assembly.parts.length > 1 ? (
            <label className="mb-2.5 block">
              <span className="kerf-mono text-[9px] tracking-[0.16em] text-kerf-faint">零件</span>
              <select
                value={part.id}
                onChange={(event) => setPickedPartId(event.target.value)}
                className="mt-1 w-full rounded-kerf-sm border border-kerf-line bg-kerf-input px-2 py-1.5 text-[11px] text-kerf-fg"
              >
                {assembly.parts.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <p className="kerf-mono text-[9px] tracking-[0.16em] text-kerf-faint">当前包围盒</p>
          <p className="kerf-mono mt-0.5 text-[11px] text-kerf-fg">
            {edgeOf(size, 0)} × {edgeOf(size, 1)} × {edgeOf(size, 2)} mm
          </p>

          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="kerf-mono min-w-0 truncate text-[11px] text-kerf-muted">
              底部 Z <span className="text-kerf-fg">{bottomZ.toFixed(3)}</span> mm
            </span>
            <button
              type="button"
              onClick={seatOnBed}
              disabled={seated}
              className="kerf-mono shrink-0 rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms] disabled:opacity-35 disabled:hover:bg-transparent"
            >
              {seated ? "已在床面" : "垫底到 Z=0"}
            </button>
          </div>

          <label className="mt-3 block">
            <span className="kerf-mono text-[9px] tracking-[0.16em] text-kerf-faint">
              把最长边设为（mm）
            </span>
            <div className="mt-1 flex gap-1.5">
              <input
                type="number"
                min="0.001"
                step="any"
                inputMode="decimal"
                value={targetMm}
                placeholder={longest >= 100 ? "220" : "100"}
                onChange={(event) => {
                  setTargetMm(event.target.value);
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") apply(factor);
                }}
                className="kerf-mono min-w-0 flex-1 rounded-kerf-sm border border-kerf-line bg-kerf-input px-2 py-1.5 text-[11px] text-kerf-fg outline-none focus:border-kerf-line-strong"
              />
              <button
                type="button"
                onClick={() => apply(factor)}
                disabled={!Number.isFinite(factor)}
                className="kerf-mono shrink-0 rounded-kerf-sm bg-kerf-accent px-2.5 py-1.5 text-[11px] text-kerf-accent-fg transition disabled:opacity-35"
              >
                应用
              </button>
            </div>
            {Number.isFinite(factor) ? (
              <p className="kerf-mono mt-1 text-[10px] text-kerf-muted">系数 ×{factor.toPrecision(4)}</p>
            ) : null}
          </label>

          <div className="mt-2.5 flex items-center gap-1.5">
            <span className="kerf-mono text-[9px] tracking-[0.16em] text-kerf-faint">快捷</span>
            {QUICK_FACTORS.map((quick) => (
              <button
                key={quick}
                type="button"
                onClick={() => apply(quick)}
                className="kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms]"
              >
                ×{quick}
              </button>
            ))}
          </div>

          <div className="mt-2.5 flex items-center gap-1.5">
            <span className="kerf-mono text-[9px] tracking-[0.16em] text-kerf-faint">朝向</span>
            {(["x", "y", "z"] as const).map((axis) => (
              <button
                key={axis}
                type="button"
                onClick={() => rotate(axis, 90)}
                title={`绕 ${axis.toUpperCase()} 轴旋转 90°`}
                className="kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms]"
              >
                {axis.toUpperCase()}90
              </button>
            ))}
            <button
              type="button"
              onClick={() => rotate("x", 180)}
              title="绕 X 轴翻面 180°"
              className="kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms]"
            >
              翻面
            </button>
          </div>

          <div className="mt-2.5 flex items-center gap-1.5">
            <button
              type="button"
              onClick={undo}
              disabled={getUndoDepth() === 0}
              className="kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms] disabled:opacity-35 disabled:hover:bg-transparent"
            >
              撤销{getUndoDepth() > 0 ? ` (${getUndoDepth()})` : ""}
            </button>
            <button
              type="button"
              onClick={() => downloadAssemblyStl(assembly)}
              className="kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms]"
            >
              导出 STL
            </button>
            <button
              type="button"
              onClick={() => void repair()}
              disabled={repairing}
              className="kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms] disabled:opacity-35"
            >
              {repairing ? "修复中…" : "修复网格"}
            </button>
            <button
              type="button"
              onClick={removePart}
              disabled={assembly.parts.length <= 1}
              title={assembly.parts.length <= 1 ? "至少保留一个零件" : "从装配里移除当前零件"}
              className="kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-danger/50 hover:bg-kerf-hover hover:text-kerf-danger active:scale-[.97] active:duration-[90ms] disabled:opacity-35 disabled:hover:border-kerf-line disabled:hover:text-kerf-muted"
            >
              移除零件
            </button>
          </div>

          {repairNote ? (
            <p className="kerf-mono mt-2.5 text-[10px] leading-4 text-kerf-fg">{repairNote}</p>
          ) : null}

          {error ? (
            <p className="kerf-mono mt-2.5 text-[10px] leading-4 text-kerf-danger">{error}</p>
          ) : null}

          <p className="mt-2.5 text-[10px] leading-5 text-kerf-faint">
            缩放、垫底、旋转、修复都烘进顶点并记入 lineage，尺寸/体积/切片一起变；可用「撤销」回退最近 20 步。
          </p>
        </div>
      ) : null}
    </details>
  );
}
