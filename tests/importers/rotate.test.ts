import { describe, expect, it } from "vitest";
import {
  buildAssemblyFromMesh,
  partSizeMm,
  rotateAssemblyPart,
  weldMesh,
  type RawMesh,
} from "../../lib/importers/common";

/** 非立方长方体，旋转后三边会互换，便于断言轴向 */
function boxMesh(sx: number, sy: number, sz: number): RawMesh {
  const corners: [number, number, number][] = [
    [0, 0, 0], [sx, 0, 0], [sx, sy, 0], [0, sy, 0],
    [0, 0, sz], [sx, 0, sz], [sx, sy, sz], [0, sy, sz],
  ];
  const faces: [number, number, number][] = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [3, 7, 6], [3, 6, 2],
    [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5],
  ];
  const values: number[] = [];
  for (const f of faces) for (const i of f) values.push(...corners[i]);
  return weldMesh(Float32Array.from(values));
}

function boxAssembly() {
  return buildAssemblyFromMesh({ fileName: "box.stl", format: "stl", mesh: boxMesh(10, 20, 30) });
}

describe("rotateAssemblyPart", () => {
  it("绕 Z 90° 互换 X/Y，Z 不变", () => {
    const source = boxAssembly();
    const rotated = rotateAssemblyPart(source, source.parts[0].id, "z", 90);
    expect(partSizeMm(rotated.parts[0])).toEqual([20, 10, 30]);
  });

  it("绕 X 90° 互换 Y/Z", () => {
    const source = boxAssembly();
    const rotated = rotateAssemblyPart(source, source.parts[0].id, "x", 90);
    expect(partSizeMm(rotated.parts[0])).toEqual([10, 30, 20]);
  });

  it("绕 Y 90° 互换 X/Z", () => {
    const source = boxAssembly();
    const rotated = rotateAssemblyPart(source, source.parts[0].id, "y", 90);
    expect(partSizeMm(rotated.parts[0])).toEqual([30, 20, 10]);
  });

  it("刚体旋转不改变体积与面数", () => {
    const source = boxAssembly();
    const rotated = rotateAssemblyPart(source, source.parts[0].id, "x", 90);
    expect(rotated.parts[0].volumeCm3).toBeCloseTo(source.parts[0].volumeCm3, 6);
    expect(rotated.parts[0].canonicalMesh.triangleCount).toBe(12);
  });

  it("绕自身中心旋转，中心不漂移", () => {
    const source = boxAssembly();
    const centerOf = (a: typeof source) => {
      const { minMm, maxMm } = a.parts[0].canonicalMesh.boundsMm;
      return [(minMm[0] + maxMm[0]) / 2, (minMm[1] + maxMm[1]) / 2, (minMm[2] + maxMm[2]) / 2];
    };
    const rotated = rotateAssemblyPart(source, source.parts[0].id, "z", 90);
    expect(centerOf(rotated)).toEqual(centerOf(source));
  });

  it("翻面 180° 后尺寸不变", () => {
    const source = boxAssembly();
    const flipped = rotateAssemblyPart(source, source.parts[0].id, "x", 180);
    expect(partSizeMm(flipped.parts[0])).toEqual([10, 20, 30]);
  });

  it("lineage 追加旋转记录", () => {
    const source = boxAssembly();
    const rotated = rotateAssemblyPart(source, source.parts[0].id, "y", 90);
    expect(rotated.parts[0].provenance.lineage).toEqual(["stl:box.stl", "rotate:y:90"]);
  });

  it("不改动传入装配（纯函数）", () => {
    const source = boxAssembly();
    const before = Array.from(source.parts[0].canonicalMesh.positions);
    rotateAssemblyPart(source, source.parts[0].id, "z", 90);
    expect(Array.from(source.parts[0].canonicalMesh.positions)).toEqual(before);
  });

  it("拒绝不存在的零件与非法角度", () => {
    const source = boxAssembly();
    expect(() => rotateAssemblyPart(source, "missing", "x", 90)).toThrow(/没有这个零件/);
    expect(() => rotateAssemblyPart(source, source.parts[0].id, "x", Number.NaN)).toThrow(
      /有限数/,
    );
  });
});