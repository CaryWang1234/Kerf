import { MeshoptSimplifier, type SimplifierFlags } from "meshoptimizer/simplifier";
import {
  AssemblySchema,
  type Assembly,
  type BoundsMm,
  type KernelId,
  type Mat4,
  type Part,
  type PrintabilityReport,
  type Provenance,
  type Vec3,
} from "../ir/types";

/* ------------------------------------------------------------------ */
/* 错误                                                                */
/* ------------------------------------------------------------------ */

export type ImportErrorCode =
  | "empty_file"
  | "invalid_stl"
  | "invalid_glb"
  | "invalid_obj"
  | "invalid_ply"
  | "invalid_off"
  | "unsupported_format"
  | "unsupported_glb_feature"
  | "no_geometry";

/** 结构化导入错误：message 给人看，hint 给下一步动作 */
export class ImportError extends Error {
  readonly code: ImportErrorCode;
  readonly hint: string;

  constructor(code: ImportErrorCode, message: string, hint = "") {
    super(message);
    this.name = "ImportError";
    this.code = code;
    this.hint = hint;
  }
}

/* ------------------------------------------------------------------ */
/* 网格                                                                */
/* ------------------------------------------------------------------ */

export interface RawMesh {
  /** mm，xyz 交错 */
  positions: Float32Array;
  /** 三角形索引 */
  indices: Uint32Array;
}

export const IDENTITY_MAT4: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** 超过该三角形数触发自动减面 */
export const SIMPLIFY_THRESHOLD_TRIANGLES = 500_000;
/** 减面目标：保留 20% 的索引数 */
export const SIMPLIFY_TARGET_RATIO = 0.2;

export function countTriangles(mesh: RawMesh): number {
  return mesh.indices.length / 3;
}

function sequentialIndices(vertexCount: number): Uint32Array {
  const indices = new Uint32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) indices[i] = i;
  return indices;
}

/** 统一负零，避免同一几何出现 -0 与 0 两种表示 */
function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * 按坐标精确焊接顶点。
 * STL 同一顶点在不同三角形里是逐位相同的 float32，字符串化后可直接比较；
 * -0 与 0 会被合并，对几何无影响。
 */
export function weldMesh(positions: Float32Array, indices?: Uint32Array): RawMesh {
  if (positions.length === 0 || positions.length % 3 !== 0) {
    throw new ImportError("no_geometry", "网格没有有效顶点", "文件可能为空或已损坏");
  }
  const vertexCount = positions.length / 3;
  const sourceIndices = indices ?? sequentialIndices(vertexCount);
  if (sourceIndices.length % 3 !== 0) {
    throw new ImportError("no_geometry", "三角形索引数量不是 3 的倍数");
  }

  const seen = new Map<string, number>();
  const weldedPositions: number[] = [];
  const weldedIndices = new Uint32Array(sourceIndices.length);

  for (let i = 0; i < sourceIndices.length; i++) {
    const sourceIndex = sourceIndices[i];
    if (sourceIndex >= vertexCount) {
      throw new ImportError("no_geometry", `顶点索引越界：${sourceIndex} ≥ ${vertexCount}`);
    }
    const x = positions[sourceIndex * 3];
    const y = positions[sourceIndex * 3 + 1];
    const z = positions[sourceIndex * 3 + 2];
    const key = `${x},${y},${z}`;
    let weldedIndex = seen.get(key);
    if (weldedIndex === undefined) {
      weldedIndex = weldedPositions.length / 3;
      seen.set(key, weldedIndex);
      weldedPositions.push(normalizeZero(x), normalizeZero(y), normalizeZero(z));
    }
    weldedIndices[i] = weldedIndex;
  }

  return { positions: Float32Array.from(weldedPositions), indices: weldedIndices };
}

export function computeBoundsMm(mesh: RawMesh): BoundsMm {
  const { positions } = mesh;
  if (positions.length === 0) {
    throw new ImportError("no_geometry", "网格没有顶点，无法计算包围盒");
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return {
    minMm: [minX, minY, minZ] as Vec3,
    maxMm: [maxX, maxY, maxZ] as Vec3,
  };
}

/** 有向四面体体积求和（mm³ → cm³）；非水密网格结果仅作参考 */
export function computeVolumeCm3(mesh: RawMesh): number {
  const { positions, indices } = mesh;
  let sixTimesVolumeMm3 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    const ax = positions[a];
    const ay = positions[a + 1];
    const az = positions[a + 2];
    const bx = positions[b];
    const by = positions[b + 1];
    const bz = positions[b + 2];
    const cx = positions[c];
    const cy = positions[c + 1];
    const cz = positions[c + 2];
    const crossX = by * cz - bz * cy;
    const crossY = bz * cx - bx * cz;
    const crossZ = bx * cy - by * cx;
    sixTimesVolumeMm3 += ax * crossX + ay * crossY + az * crossZ;
  }
  return Math.abs(sixTimesVolumeMm3 / 6) / 1000;
}

/* ------------------------------------------------------------------ */
/* 减面                                                                */
/* ------------------------------------------------------------------ */

const SIMPLIFY_FLAGS: SimplifierFlags[] = ["Permissive"];
/** 相对误差上限，0.02 = 2%；超过阈值仍达不到 20% 时接受 meshopt 的最优结果 */
const SIMPLIFY_TARGET_ERROR = 0.02;

export async function simplifyMesh(mesh: RawMesh, ratio: number): Promise<RawMesh> {
  await MeshoptSimplifier.ready;
  const targetIndexCount = Math.max(3, Math.floor((mesh.indices.length * ratio) / 3) * 3);
  const [simplifiedIndices] = MeshoptSimplifier.simplify(
    mesh.indices,
    mesh.positions,
    3,
    targetIndexCount,
    SIMPLIFY_TARGET_ERROR,
    SIMPLIFY_FLAGS,
  );
  if (simplifiedIndices.length === 0) return mesh;

  // compactMesh 原地重写索引并返回 [旧顶点 → 新顶点, 新顶点数]
  const [remap, uniqueVertexCount] = MeshoptSimplifier.compactMesh(simplifiedIndices);
  const compactPositions = new Float32Array(uniqueVertexCount * 3);
  for (let oldIndex = 0; oldIndex < remap.length; oldIndex++) {
    const newIndex = remap[oldIndex];
    compactPositions[newIndex * 3] = mesh.positions[oldIndex * 3];
    compactPositions[newIndex * 3 + 1] = mesh.positions[oldIndex * 3 + 1];
    compactPositions[newIndex * 3 + 2] = mesh.positions[oldIndex * 3 + 2];
  }
  return { positions: compactPositions, indices: simplifiedIndices };
}

export interface MaybeSimplifyResult {
  mesh: RawMesh;
  simplified: boolean;
  originalTriangleCount: number;
}

export async function maybeSimplifyMesh(
  mesh: RawMesh,
  options: { thresholdTriangles?: number; ratio?: number } = {},
): Promise<MaybeSimplifyResult> {
  const threshold = options.thresholdTriangles ?? SIMPLIFY_THRESHOLD_TRIANGLES;
  const ratio = options.ratio ?? SIMPLIFY_TARGET_RATIO;
  const originalTriangleCount = countTriangles(mesh);
  if (originalTriangleCount <= threshold) {
    return { mesh, simplified: false, originalTriangleCount };
  }
  const simplifiedMesh = await simplifyMesh(mesh, ratio);
  return { mesh: simplifiedMesh, simplified: true, originalTriangleCount };
}

/* ------------------------------------------------------------------ */
/* Assembly 构造                                                       */
/* ------------------------------------------------------------------ */

const DEFAULT_MATERIAL = {
  id: "unassigned",
  name: "未指定材料",
  colorHex: "#d4d4d4",
} as const;

export interface BuildAssemblyInput {
  fileName: string;
  format: "stl" | "glb" | "obj" | "ply" | "off" | "scad";
  mesh: RawMesh;
  printability?: PrintabilityReport;
  provenance?: Partial<Provenance>;
  activeKernel?: KernelId | null;
}

function stripExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return base.replace(/\.[^.]+$/, "");
}

const UNCHECKED_PRINTABILITY: PrintabilityReport = {
  status: "unchecked",
  manifold: null,
  minWallMm: null,
  inspectedAt: null,
  issues: [],
};

function buildPart(input: BuildAssemblyInput): Part {
  const partId = crypto.randomUUID();
  const baseName = stripExtension(input.fileName) || "未命名模型";
  const boundsMm = computeBoundsMm(input.mesh);
  const isCodeCad = input.format === "scad";
  return {
    id: partId,
    name: baseName,
    representations: {},
    activeKernel: input.activeKernel !== undefined ? input.activeKernel : isCodeCad ? "scad" : null,
    canonicalMesh: {
      format: "tri-mesh-v1",
      positions: input.mesh.positions,
      indices: input.mesh.indices,
      triangleCount: countTriangles(input.mesh),
      boundsMm,
    },
    material: { ...DEFAULT_MATERIAL },
    volumeCm3: computeVolumeCm3(input.mesh),
    printability: input.printability ?? UNCHECKED_PRINTABILITY,
    provenance: {
      kind: isCodeCad ? "code-cad" : "import",
      editable: isCodeCad,
      regenerable: isCodeCad,
      lineage: [`${input.format}:${input.fileName}`],
      ...input.provenance,
    },
    dirty: false,
  };
}

/** 所有导入器与建模内核唯一的 Assembly 出口，保证下游结构一致 */
export function buildAssemblyFromMesh(input: BuildAssemblyInput): Assembly {
  const part = buildPart(input);
  const assembly: Assembly = {
    id: crypto.randomUUID(),
    name: part.name,
    units: "mm",
    up: "Z",
    parts: [part],
    instances: [
      {
        id: crypto.randomUUID(),
        partId: part.id,
        transform: IDENTITY_MAT4,
        qty: 1,
      },
    ],
    bomConfig: { includePurchased: true, currency: "CNY" },
    metadata: { createdAt: new Date(), version: 1 },
  };

  return AssemblySchema.parse(assembly);
}

/** 向现有装配追加一个 Part + Instance（搜索导入的模型走这里） */
export function appendAssemblyPart(
  assembly: Assembly,
  input: Omit<BuildAssemblyInput, "activeKernel">,
): Assembly {
  const part = buildPart(input);
  const next: Assembly = {
    ...assembly,
    parts: [...assembly.parts, part],
    instances: [
      ...assembly.instances,
      { id: crypto.randomUUID(), partId: part.id, transform: IDENTITY_MAT4, qty: 1 },
    ],
  };
  return AssemblySchema.parse(next);
}
