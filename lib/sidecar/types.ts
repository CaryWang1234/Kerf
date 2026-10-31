export interface SidecarParamDef {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  line: number;
}

export interface SidecarMesh {
  /** mm，xyz 交错 */
  positions: number[];
  indices: number[];
}

export interface SidecarReport {
  manifold: boolean;
  manifoldStatus: string;
  watertight: boolean;
  windingConsistent: boolean;
  minWallMm: number | null;
  volumeCm3: number;
  triangleCount: number;
  issues: string[];
}

export interface RenderSuccess {
  ok: true;
  kernel: "scad";
  mesh: SidecarMesh;
  images: string[];
  imageWarning: string;
  report: SidecarReport;
  boundsMm: { min: [number, number, number]; max: [number, number, number] };
  durationMs: number;
  stderrTail: string;
}

export interface RenderFailure {
  ok: false;
  stage: string;
  error: string;
  stderrTail: string;
  hint: string;
}

export type SidecarRenderResult = RenderSuccess | RenderFailure;

export interface SidecarHealth {
  ok: boolean;
  service: string;
  version: string;
  python: string;
  openscad: {
    available: boolean;
    path: string | null;
    version: string | null;
  };
}

export interface DefaultModel {
  ok: boolean;
  name: string;
  source: string;
}
