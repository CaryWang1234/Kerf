"use client";

import type { ParamDef } from "@/lib/kernels/types";

export interface ParamPanelProps {
  params: ParamDef[];
  values: Record<string, number>;
  onChange: (name: string, value: number) => void;
  disabled?: boolean;
}

function decimalsFor(step: number): number {
  if (step < 0.05) return 3;
  if (step < 0.5) return 2;
  if (step < 1) return 1;
  return 0;
}

export default function ParamPanel({ params, values, onChange, disabled = false }: ParamPanelProps) {
  if (params.length === 0) {
    return (
      <p className="px-3.5 py-4 text-[11px] leading-5 text-kerf-muted">
        源码里还没有参数。给变量加上
        <span className="kerf-mono text-kerf-fg"> {"// [min:max]"}</span>
        注释即可生成滑块。
      </p>
    );
  }

  return (
    <div className="divide-y divide-kerf-line/70">
      {params.map((param) => {
        const value = values[param.name] ?? param.value;
        const decimals = decimalsFor(param.step);
        return (
          <div key={param.name} className="px-3.5 py-3.5">
            <div className="flex items-baseline justify-between gap-3">
              <label
                htmlFor={`param-${param.name}`}
                className="kerf-mono min-w-0 truncate text-[11px] text-kerf-muted"
              >
                {param.name}
              </label>
              <span className="kerf-mono shrink-0 text-[12px] text-kerf-fg">
                {value.toFixed(decimals)}
                <span className="ml-1 text-kerf-faint">mm</span>
              </span>
            </div>
            <input
              id={`param-${param.name}`}
              className="kerf-slider mt-2"
              type="range"
              min={param.min}
              max={param.max}
              step={param.step}
              value={value}
              disabled={disabled}
              onChange={(event) => onChange(param.name, Number(event.target.value))}
            />
            <div className="kerf-mono mt-0.5 flex justify-between text-[9px] text-kerf-faint">
              <span>{param.min}</span>
              <span>{param.max}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
