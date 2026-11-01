import type { Assembly } from "@/lib/ir/types";

export interface AssemblyWire {
  id: string;
  name: string;
  units: "mm";
  up: "Z";
  parts: Array<{
    id: string;
    name: string;
    material: { id: string };
    canonicalMesh: { positions: number[]; indices: number[] };
  }>;
  instances: Array<{
    id: string;
    partId: string;
    transform: number[];
    qty: number;
  }>;
}

export interface PlatePlacement {
  instanceId: string;
  materialId: string;
  offsetMm: [number, number, number];
  widthMm: number;
  depthMm: number;
  heightMm: number;
}

export interface PlateSuccess {
  ok: true;
  bedMm: number;
  spacingMm: number;
  items: PlatePlacement[];
  count: number;
  totalTriangles: number;
}

export interface SliceSuccess {
  ok: true;
  engine: string;
  engineLabel: string;
  profile: {
    machine: string;
    process: string;
    filament: string;
  };
  placements: Array<{
    instanceId: string;
    materialId: string;
    offsetMm: [number, number, number];
  }>;
  filename: string;
  gcodePath: string;
  gcodeBytes: number;
  durationMs: number;
  stderrTail: string;
  bedMm: number;
  printTime: string;
  /** 本次真的写进工艺预设副本的覆盖参数（逻辑名） */
  appliedOverrides?: string[];
  /** 该引擎未核实、被丢弃的覆盖参数：不能静默假装生效（§6.6 规则 2） */
  droppedOverrides?: string[];
}

export interface PipelineFailure {
  ok: false;
  stage: string;
  error: string;
  hint: string;
  stderrTail?: string;
  engine?: string;
  engineLabel?: string;
}

export type PlateResult = PlateSuccess | PipelineFailure;
export type SliceResult = SliceSuccess | PipelineFailure;
