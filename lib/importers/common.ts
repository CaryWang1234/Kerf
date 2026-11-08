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

export interface ImportOptions {
  /** 默认开启；关掉后即使超过阈值也保留原始网格（体积/面数/切片精度都按原网格走） */
  simplify?: boolean;
}

export async function maybeSimplifyMesh(
  mesh: RawMesh,
  options: ImportOptions & { thresholdTriangles?: number; ratio?: number } = {},
): Promise<MaybeSimplifyResult> {
  const threshold = options.thresholdTriangles ?? SIMPLIFY_THRESHOLD_TRIANGLES;
  const ratio = options.ratio ?? SIMPLIFY_TARGET_RATIO;
  const originalTriangleCount = countTriangles(mesh);
  if (options.simplify === false || originalTriangleCount <= threshold) {
    return { mesh, simplified: false, originalTriangleCount };
  }
  const simplifiedMesh = await simplifyMesh(mesh, ratio);
  const finalTriangleCount = countTriangles(simplifiedMesh);
  if (finalTriangleCount >= originalTriangleCount) {
    // meshopt 在 2% 误差内做不到 20%（重合面、退化网格）时原样返回。
    // DECISION: 不能报 simplified:true —— 那会让界面写出「自动减面 520,200 → 520,200」
    // 这种假账，用户以为几何被处理过，实际一个面都没少。
    return { mesh, simplified: false, originalTriangleCount };
  }
  return { mesh: simplifiedMesh, simplified: true, originalTriangleCount };
}

/**
 * 把「被减面」这件事记进 lineage。
 * DECISION: 之前只 console.warn，用户在界面上看到的面数已经是减面后的，
 * 完全不知道自己丢了 80% 的几何。记进 IR 后界面和 AI 快照都能引用同一份事实。
 */
export function markSimplified(assembly: Assembly, result: MaybeSimplifyResult): Assembly {
  const tag = `simplify:${result.originalTriangleCount}:${countTriangles(result.mesh)}`;
  const next: Assembly = {
    ...assembly,
    parts: assembly.parts.map((part) => ({
      ...part,
      provenance: { ...part.provenance, lineage: [...part.provenance.lineage, tag] },
    })),
  };
  return AssemblySchema.parse(next);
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

/**
 * 从装配里移除一个零件及其实例。
 * DECISION: 至少保留一个零件——清空装配会就地卸载 3D 视口，触发
 * React 19 + R3F 的 removeChild 问题；要重新开始请新建项目。
 */
export function removeAssemblyPart(assembly: Assembly, partId: string): Assembly {
  if (!assembly.parts.some((part) => part.id === partId)) {
    throw new Error(`装配里没有这个零件：${partId}`);
  }
  if (assembly.parts.length <= 1) {
    throw new Error("至少要保留一个零件");
  }
  const next: Assembly = {
    ...assembly,
    parts: assembly.parts.filter((part) => part.id !== partId),
    instances: assembly.instances.filter((instance) => instance.partId !== partId),
  };
  return AssemblySchema.parse(next);
}

/**
 * 按系数缩放一个零件，结果烘进顶点而不是写 instance.transform。
 *
 * DECISION: boundsMm 与 volumeCm3 都是按原始顶点算的（见 buildPart），走
 * instance.transform 会让尺寸标签和 BOM 体积说谎，而切片与可打印性检查吃的
 * 正是烘焙后的几何。缩放是用户明示的几何编辑，不是 CLAUDE.md §4 禁止的
 * 「运行时单位自动转换」。
 *
 * 以世界原点为锚：以原点为中心的件缩放后仍在中心，偏心件会同时被推开。
 */
export function scaleAssemblyPart(
  assembly: Assembly,
  partId: string,
  factor: number,
): Assembly {
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new Error(`缩放系数必须是正的有限数：${factor}`);
  }
  const target = assembly.parts.find((part) => part.id === partId);
  if (!target) {
    throw new Error(`装配里没有这个零件：${partId}`);
  }
  const positions = Float32Array.from(target.canonicalMesh.positions, (value) => value * factor);
  const mesh: RawMesh = { positions, indices: target.canonicalMesh.indices };
  const next: Assembly = {
    ...assembly,
    parts: assembly.parts.map((part) =>
      part.id === partId
        ? {
            ...part,
            canonicalMesh: {
              ...part.canonicalMesh,
              positions,
              boundsMm: computeBoundsMm(mesh),
            },
            volumeCm3: computeVolumeCm3(mesh),
            provenance: {
              ...part.provenance,
              lineage: [...part.provenance.lineage, `scale:${+factor.toFixed(6)}`],
            },
          }
        : part,
    ),
  };
  return AssemblySchema.parse(next);
}

export type RotateAxis = "x" | "y" | "z";

/** 直角倍数时把 cos/sin 吸附到 {-1,0,1}，避免 90° 旋转留下 1e-16 级漂移 */
function snapTrig(value: number): number {
  if (Math.abs(value) < 1e-12) return 0;
  if (Math.abs(value - 1) < 1e-12) return 1;
  if (Math.abs(value + 1) < 1e-12) return -1;
  return value;
}

/**
 * 绕零件自身包围盒中心旋转（烘焙进顶点），用于打印朝向/翻面。
 *
 * DECISION: 与 scale/seat 同一理由——instance.transform 会让 boundsMm 与体积说谎。
 * 绕自身中心旋转保持零件位置不漂移；旋转是刚体变换（det=+1），不改变绕向与体积，
 * 法线无需重排。旋转后通常需再垫底，交由用户显式触发。
 */
export function rotateAssemblyPart(
  assembly: Assembly,
  partId: string,
  axis: RotateAxis,
  degrees: number,
): Assembly {
  if (!Number.isFinite(degrees)) {
    throw new Error(`旋转角度必须是有限数：${degrees}`);
  }
  const target = assembly.parts.find((part) => part.id === partId);
  if (!target) {
    throw new Error(`装配里没有这个零件：${partId}`);
  }
  const rad = (degrees * Math.PI) / 180;
  const c = snapTrig(Math.cos(rad));
  const s = snapTrig(Math.sin(rad));
  const { minMm, maxMm } = target.canonicalMesh.boundsMm;
  const cx = (minMm[0] + maxMm[0]) / 2;
  const cy = (minMm[1] + maxMm[1]) / 2;
  const cz = (minMm[2] + maxMm[2]) / 2;

  const source = target.canonicalMesh.positions;
  const positions = new Float32Array(source.length);
  for (let i = 0; i < source.length; i += 3) {
    const x = source[i] - cx;
    const y = source[i + 1] - cy;
    const z = source[i + 2] - cz;
    let rx = x;
    let ry = y;
    let rz = z;
    if (axis === "x") {
      ry = c * y - s * z;
      rz = s * y + c * z;
    } else if (axis === "y") {
      rx = c * x + s * z;
      rz = -s * x + c * z;
    } else {
      rx = c * x - s * y;
      ry = s * x + c * y;
    }
    positions[i] = normalizeZero(rx + cx);
    positions[i + 1] = normalizeZero(ry + cy);
    positions[i + 2] = normalizeZero(rz + cz);
  }
  const mesh: RawMesh = { positions, indices: target.canonicalMesh.indices };
  const next: Assembly = {
    ...assembly,
    parts: assembly.parts.map((part) =>
      part.id === partId
        ? {
            ...part,
            canonicalMesh: {
              ...part.canonicalMesh,
              positions,
              boundsMm: computeBoundsMm(mesh),
            },
            volumeCm3: computeVolumeCm3(mesh),
            provenance: {
              ...part.provenance,
              lineage: [...part.provenance.lineage, `rotate:${axis}:${+degrees.toFixed(3)}`],
            },
          }
        : part,
    ),
  };
  return AssemblySchema.parse(next);
}

/** 零件三个轴向的尺寸（mm），由 boundsMm 派生 */
export function partSizeMm(part: Part): [number, number, number] {
  const { minMm, maxMm } = part.canonicalMesh.boundsMm;
  return [maxMm[0] - minMm[0], maxMm[1] - minMm[1], maxMm[2] - minMm[2]];
}

/** 零件最低点相对热床面的高度（mm）：负数=沉到床下，正数=悬空 */
export function partBottomZMm(part: Part): number {
  return part.canonicalMesh.boundsMm.minMm[2];
}

/**
 * 把零件沿 Z 移到热床面上（minZ = 0），平移烘进顶点。
 *
 * DECISION: 和 scaleAssemblyPart 同一个理由——instance.transform 会让 boundsMm
 * 说谎，而床面判定、AI 快照读的都是烘焙后的几何（CLAUDE.md §4：热床原点在左前角）。
 * 扫描件/雕刻件常带任意 Z 偏移甚至整件沉到床下，不垫底第一层就贴不上床。
 *
 * 已经在床上（|dz| < 1e-6）时原样返回：不重排顶点、也不留 lineage 痕迹。
 */
export function seatPartOnBed(assembly: Assembly, partId: string): Assembly {
  const target = assembly.parts.find((part) => part.id === partId);
  if (!target) {
    throw new Error(`装配里没有这个零件：${partId}`);
  }
  const dz = -partBottomZMm(target);
  if (!Number.isFinite(dz)) {
    throw new Error(`零件底部 Z 不是有限数：${partId}`);
  }
  if (Math.abs(dz) < 1e-6) return assembly;

  const source = target.canonicalMesh.positions;
  const positions = Float32Array.from(source);
  for (let offset = 2; offset < positions.length; offset += 3) {
    positions[offset] = normalizeZero(positions[offset] + dz);
  }
  const mesh: RawMesh = { positions, indices: target.canonicalMesh.indices };
  const next: Assembly = {
    ...assembly,
    parts: assembly.parts.map((part) =>
      part.id === partId
        ? {
            ...part,
            canonicalMesh: {
              ...part.canonicalMesh,
              positions,
              boundsMm: computeBoundsMm(mesh),
            },
            volumeCm3: computeVolumeCm3(mesh),
            provenance: {
              ...part.provenance,
              lineage: [...part.provenance.lineage, `seat:${+dz.toFixed(6)}`],
            },
          }
        : part,
    ),
  };
  return AssemblySchema.parse(next);
}
