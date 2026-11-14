import { AssemblySchema, type Assembly, type Part, type Vec3 } from "../ir/types";
import { computeBoundsMm, computeVolumeCm3, type RawMesh } from "./common";

/**
 * 手动摆放：平移烘进顶点，与 scale/seat/rotate 同一 DECISION——
 * instance.transform 会让 boundsMm 说谎，而排盘、切片、床面判定吃的都是烘焙几何。
 * 拖拽过程中的视觉偏移不写回 IR，松手才调这里烘焙一次。
 */

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function translatedPart(part: Part, deltaMm: Vec3): Part {
  const source = part.canonicalMesh.positions;
  const positions = new Float32Array(source.length);
  for (let i = 0; i < source.length; i += 3) {
    positions[i] = normalizeZero(source[i] + deltaMm[0]);
    positions[i + 1] = normalizeZero(source[i + 1] + deltaMm[1]);
    positions[i + 2] = normalizeZero(source[i + 2] + deltaMm[2]);
  }
  const mesh: RawMesh = { positions, indices: part.canonicalMesh.indices };
  const tag = deltaMm.map((value) => +value.toFixed(3)).join(",");
  return {
    ...part,
    canonicalMesh: { ...part.canonicalMesh, positions, boundsMm: computeBoundsMm(mesh) },
    volumeCm3: computeVolumeCm3(mesh),
    provenance: { ...part.provenance, lineage: [...part.provenance.lineage, `move:${tag}`] },
  };
}

function withTranslatedPart(assembly: Assembly, partId: string, deltaMm: Vec3): Assembly {
  const next: Assembly = {
    ...assembly,
    parts: assembly.parts.map((part) => (part.id === partId ? translatedPart(part, deltaMm) : part)),
  };
  return AssemblySchema.parse(next);
}

function requirePart(assembly: Assembly, partId: string): Part {
  const target = assembly.parts.find((part) => part.id === partId);
  if (!target) throw new Error(`装配里没有这个零件：${partId}`);
  return target;
}

/** 平移一个零件（mm）。零位移原样返回：不重排顶点、不留 lineage。 */
export function translateAssemblyPart(assembly: Assembly, partId: string, deltaMm: Vec3): Assembly {
  requirePart(assembly, partId);
  if (deltaMm.some((value) => !Number.isFinite(value))) {
    throw new Error("平移量必须是有限数");
  }
  if (deltaMm.every((value) => Math.abs(value) < 1e-6)) return assembly;
  return withTranslatedPart(assembly, partId, deltaMm);
}

/** 零件包围盒中心（mm） */
export function partCenterMm(part: Part): Vec3 {
  const { minMm, maxMm } = part.canonicalMesh.boundsMm;
  return [
    (minMm[0] + maxMm[0]) / 2,
    (minMm[1] + maxMm[1]) / 2,
    (minMm[2] + maxMm[2]) / 2,
  ];
}

/** XY 居中到热床（热床原点左前角，边长 bedMm）；Z 不动 */
export function centerPartOnBed(assembly: Assembly, partId: string, bedMm: number): Assembly {
  const part = requirePart(assembly, partId);
  const center = partCenterMm(part);
  return translateAssemblyPart(assembly, partId, [bedMm / 2 - center[0], bedMm / 2 - center[1], 0]);
}

export type BedEdge = "left" | "right" | "front" | "back";

/** 贴热床某条边（留 marginMm 缝隙）；front 是 Y=0 一侧（相机一侧） */
export function alignPartToBed(
  assembly: Assembly,
  partId: string,
  edge: BedEdge,
  bedMm: number,
  marginMm = 0,
): Assembly {
  const part = requirePart(assembly, partId);
  const { minMm, maxMm } = part.canonicalMesh.boundsMm;
  let delta: Vec3 = [0, 0, 0];
  if (edge === "left") delta = [marginMm - minMm[0], 0, 0];
  else if (edge === "right") delta = [bedMm - marginMm - maxMm[0], 0, 0];
  else if (edge === "front") delta = [0, marginMm - minMm[1], 0];
  else delta = [0, bedMm - marginMm - maxMm[1], 0];
  return translateAssemblyPart(assembly, partId, delta);
}

/**
 * 自动排布：按当前零件顺序逐行摆上热床（每件垫底到 Z=0，间距兼作四边留白）。
 * 放不下就整盘报错，不摆出一半悬在床外的盘。
 */
export function arrangePartsOnBed(assembly: Assembly, bedMm: number, spacingMm = 5): Assembly {
  if (!Number.isFinite(bedMm) || bedMm <= 0) throw new Error("热床边长必须是正数");
  if (!Number.isFinite(spacingMm) || spacingMm < 0) throw new Error("间距不能是负数");
  let next = assembly;
  let cursorX = spacingMm;
  let cursorY = spacingMm;
  let rowDepth = 0;
  for (const part of assembly.parts) {
    const { minMm, maxMm } = part.canonicalMesh.boundsMm;
    const width = maxMm[0] - minMm[0];
    const depth = maxMm[1] - minMm[1];
    if (width > bedMm - spacingMm * 2 || depth > bedMm - spacingMm * 2) {
      throw new Error(`「${part.name}」比热床还大，摆不下`);
    }
    if (cursorX + width > bedMm - spacingMm) {
      cursorX = spacingMm;
      cursorY += rowDepth + spacingMm;
      rowDepth = 0;
    }
    if (cursorY + depth > bedMm - spacingMm) {
      throw new Error(`热床放不下全部 ${assembly.parts.length} 个零件（间距 ${spacingMm} mm）`);
    }
    next = translateAssemblyPart(next, part.id, [
      cursorX - minMm[0],
      cursorY - minMm[1],
      -minMm[2],
    ]);
    cursorX += width + spacingMm;
    rowDepth = Math.max(rowDepth, depth);
  }
  return next;
}