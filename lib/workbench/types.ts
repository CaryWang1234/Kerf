import type { PlateResult, SliceResult } from "@/lib/plate/types";
import type { BomRow } from "@/lib/sidecar/types";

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

/**
 * 当前这一盘的排盘/切片结果。放进工作台而不是打印页 state：
 * 切走再回来、或人在建模页问 AI「这盘要打多久」，答案都该还在。
 */
export interface WorkbenchJob {
  /** 结果是对哪一份装配算的；与当前零件对不上就是过期结果 */
  fingerprint: string;
  plate: PlateResult | null;
  slice: SliceResult | null;
  updatedAt: number;
}
