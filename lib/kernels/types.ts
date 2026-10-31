import type { PrintabilityReport } from "@/lib/ir/types";

/** KAL：内核抽象层接口（CLAUDE.md §5）。P1 只有 scad 在 sidecar 中实现。 */
export type KernelId = "scad" | "b123d" | "bpy";
export type KernelCapability = "render" | "params" | "validate" | "bom";

export interface ParamDef {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** 源码行号，1-based */
  line: number;
}

export interface KernelMesh {
  /** mm，xyz 交错 */
  positions: Float32Array;
  indices: Uint32Array;
}

export interface RenderResult {
  mesh: KernelMesh;
  images: string[];
  report: PrintabilityReport;
  stderrTail: string;
  durationMs: number;
}

export interface BomItem {
  partName: string;
  qty: number;
  sourceLine?: number;
}

export interface ModelKernel {
  id: KernelId;
  name: string;
  fileExt: string;
  capabilities: KernelCapability[];
  render(src: string, params: Record<string, number>): Promise<RenderResult>;
  validate(result: RenderResult): Promise<PrintabilityReport>;
  extractParams(src: string): ParamDef[];
  extractBom(src: string, stderr: string): BomItem[];
}
