"use client";

import { useMemo, useState } from "react";
import {
  partBottomZMm,
  partSizeMm,
  scaleAssemblyPart,
  seatPartOnBed,
} from "@/lib/importers/common";
import { setWorkbenchAssembly, useWorkbench } from "@/lib/workbench";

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
      // 缩放不改来源：origin 保持 import/model，只换装配内容
      setWorkbenchAssembly(scaleAssemblyPart(assembly, part.id, nextFactor), workbench.origin);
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
      setWorkbenchAssembly(seatPartOnBed(assembly, part.id), workbench.origin);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "垫底失败");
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

          {error ? (
            <p className="kerf-mono mt-2.5 text-[10px] leading-4 text-kerf-danger">{error}</p>
          ) : null}

          <p className="mt-2.5 text-[10px] leading-5 text-kerf-faint">
            以世界原点为锚，缩放与垫底都直接烘进顶点：尺寸标签、体积与切片会一起变，且不可撤销。
          </p>
        </div>
      ) : null}
    </details>
  );
}
