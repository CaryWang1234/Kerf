"use client";

import { useMemo, useState } from "react";
import {
  alignPartToBed,
  arrangePartsOnBed,
  centerPartOnBed,
  partCenterMm,
  translateAssemblyPart,
  type BedEdge,
} from "@/lib/importers/placement";
import type { Assembly, Vec3 } from "@/lib/ir/types";
import { applyWorkbenchEdit, getWorkbench, useWorkbench } from "@/lib/workbench";

const BED_MM = 220;

const EDGE_LABELS: { edge: BedEdge; label: string }[] = [
  { edge: "left", label: "左" },
  { edge: "right", label: "右" },
  { edge: "front", label: "前" },
  { edge: "back", label: "后" },
];

/**
 * 手动摆放卡片：X/Y 是包围盒中心坐标，Z 是最低点高度（热床原点左前角）。
 * 所有动作都走 applyWorkbenchEdit，头部「撤销」可回退。
 */
export default function PlacementTools({ selectedPartId }: { selectedPartId: string | null }) {
  const assembly = useWorkbench().assembly;
  const [error, setError] = useState<string | null>(null);

  const part = useMemo(() => {
    if (!assembly) return null;
    return assembly.parts.find((candidate) => candidate.id === selectedPartId) ?? assembly.parts[0];
  }, [assembly, selectedPartId]);

  if (!assembly || !part) return null;
  const partId = part.id;
  const center = partCenterMm(part);
  const bottomZ = part.canonicalMesh.boundsMm.minMm[2];
  // 输入框非受控：key 带当前值，任何编辑（含撤销/拖拽）后自动刷新
  const fields = [
    { axis: 0 as const, label: "X 中心", value: center[0] },
    { axis: 1 as const, label: "Y 中心", value: center[1] },
    { axis: 2 as const, label: "底 Z", value: bottomZ },
  ];

  function edit(run: (current: Assembly) => Assembly) {
    try {
      const current = getWorkbench();
      if (!current.assembly) return;
      applyWorkbenchEdit(run(current.assembly), current.origin);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "摆放失败");
    }
  }

  function commitAxis(axis: 0 | 1 | 2, raw: string) {
    const value = Number(raw);
    if (!raw.trim() || !Number.isFinite(value)) {
      setError("坐标要填数字（mm）");
      return;
    }
    const current = axis === 2 ? bottomZ : center[axis];
    const delta: Vec3 = [0, 0, 0];
    delta[axis] = value - current;
    edit((next) => translateAssemblyPart(next, partId, delta));
  }

  const buttonClass =
    "kerf-mono rounded-kerf-sm border border-kerf-line px-2 py-1 text-[10px] text-kerf-muted transition duration-[140ms] hover:border-kerf-line-strong hover:bg-kerf-hover hover:text-kerf-fg active:scale-[.97] active:duration-[90ms]";

  return (
    <div className="absolute right-4 top-14 w-[248px] rounded-kerf-lg border border-kerf-line bg-kerf-card/90 px-3.5 py-3 shadow-lg shadow-black/25 backdrop-blur-md">
      <div className="flex items-baseline justify-between gap-2">
        <p className="kerf-mono text-[9px] tracking-[0.18em] text-kerf-faint">摆放</p>
        <p className="kerf-mono min-w-0 truncate text-[9px] text-kerf-muted" title={part.name}>
          {part.name}
        </p>
      </div>
      <p className="mt-1 text-[10px] leading-4 text-kerf-faint">在视口里直接拖动零件，或填坐标：</p>
      <div className="mt-2 grid grid-cols-3 gap-1.5">
        {fields.map((field) => (
          <label key={field.axis} className="block min-w-0">
            <span className="kerf-mono mb-0.5 block text-[8px] tracking-[0.1em] text-kerf-faint">
              {field.label}
            </span>
            <input
              key={`${part.id}:${field.value.toFixed(3)}`}
              defaultValue={field.value.toFixed(1)}
              inputMode="decimal"
              onBlur={(event) => commitAxis(field.axis, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitAxis(field.axis, event.currentTarget.value);
                }
              }}
              className="kerf-mono h-7 w-full rounded-kerf-sm border border-kerf-line bg-kerf-bg px-1.5 text-[10px] text-kerf-fg outline-none transition focus:border-kerf-line-strong"
            />
          </label>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button
          type="button"
          className={buttonClass}
          onClick={() => edit((next) => centerPartOnBed(next, part.id, BED_MM))}
        >
          居中热床
        </button>
        {EDGE_LABELS.map((item) => (
          <button
            key={item.edge}
            type="button"
            className={buttonClass}
            title={`贴热床${item.label}边`}
            onClick={() => edit((next) => alignPartToBed(next, part.id, item.edge, BED_MM))}
          >
            贴{item.label}
          </button>
        ))}
        <button
          type="button"
          className={buttonClass}
          title={`全部 ${assembly.parts.length} 个零件逐行摆上热床，间距 5 mm`}
          onClick={() => edit((next) => arrangePartsOnBed(next, BED_MM))}
        >
          自动排布
        </button>
      </div>
      {error ? <p className="mt-2 text-[10px] leading-4 text-kerf-danger">{error}</p> : null}
    </div>
  );
}