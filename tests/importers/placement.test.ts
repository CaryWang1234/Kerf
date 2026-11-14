import { describe, expect, it } from "vitest";
import {
  appendAssemblyPart,
  buildAssemblyFromMesh,
  partSizeMm,
  weldMesh,
  type RawMesh,
} from "../../lib/importers/common";
import {
  alignPartToBed,
  arrangePartsOnBed,
  centerPartOnBed,
  partCenterMm,
  translateAssemblyPart,
} from "../../lib/importers/placement";

function boxMesh(sx: number, sy: number, sz: number, ox = 0, oy = 0, oz = 0): RawMesh {
  const corners: [number, number, number][] = [
    [ox, oy, oz], [ox + sx, oy, oz], [ox + sx, oy + sy, oz], [ox, oy + sy, oz],
    [ox, oy, oz + sz], [ox + sx, oy, oz + sz], [ox + sx, oy + sy, oz + sz], [ox, oy + sy, oz + sz],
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

function boxAssembly(sx = 10, sy = 20, sz = 30, ox = 0, oy = 0, oz = 0) {
  return buildAssemblyFromMesh({
    fileName: "box.stl",
    format: "stl",
    mesh: boxMesh(sx, sy, sz, ox, oy, oz),
  });
}

describe("translateAssemblyPart", () => {
  it("平移烘进顶点并更新 bounds，尺寸与体积不变", () => {
    const source = boxAssembly();
    const moved = translateAssemblyPart(source, source.parts[0].id, [5, -10, 20]);
    const { minMm, maxMm } = moved.parts[0].canonicalMesh.boundsMm;
    expect(minMm).toEqual([5, -10, 20]);
    expect(maxMm).toEqual([15, 10, 50]);
    expect(partSizeMm(moved.parts[0])).toEqual([10, 20, 30]);
    expect(moved.parts[0].volumeCm3).toBeCloseTo(source.parts[0].volumeCm3, 6);
  });

  it("lineage 追加 move 记录", () => {
    const source = boxAssembly();
    const moved = translateAssemblyPart(source, source.parts[0].id, [1, 2, 3]);
    expect(moved.parts[0].provenance.lineage).toEqual(["stl:box.stl", "move:1,2,3"]);
  });

  it("零位移原样返回，不留 lineage", () => {
    const source = boxAssembly();
    expect(translateAssemblyPart(source, source.parts[0].id, [0, 0, 0])).toBe(source);
  });

  it("不改动传入装配（纯函数）", () => {
    const source = boxAssembly();
    const before = Array.from(source.parts[0].canonicalMesh.positions);
    translateAssemblyPart(source, source.parts[0].id, [9, 9, 9]);
    expect(Array.from(source.parts[0].canonicalMesh.positions)).toEqual(before);
  });

  it("拒绝不存在的零件与非有限位移", () => {
    const source = boxAssembly();
    expect(() => translateAssemblyPart(source, "missing", [1, 0, 0])).toThrow(/没有这个零件/);
    expect(() => translateAssemblyPart(source, source.parts[0].id, [Number.NaN, 0, 0])).toThrow(/有限数/);
  });
});

describe("centerPartOnBed", () => {
  it("XY 居中到 220 热床，Z 不动", () => {
    const source = boxAssembly(10, 20, 30, 500, -300, 7);
    const centered = centerPartOnBed(source, source.parts[0].id, 220);
    expect(partCenterMm(centered.parts[0]).slice(0, 2)).toEqual([110, 110]);
    expect(centered.parts[0].canonicalMesh.boundsMm.minMm[2]).toBe(7);
  });
});

describe("alignPartToBed", () => {
  it("四条边分别对齐，留 2mm 缝隙", () => {
    const source = boxAssembly(10, 20, 30, 500, 500, 0);
    const id = source.parts[0].id;
    expect(alignPartToBed(source, id, "left", 220, 2).parts[0].canonicalMesh.boundsMm.minMm[0]).toBe(2);
    expect(alignPartToBed(source, id, "right", 220, 2).parts[0].canonicalMesh.boundsMm.maxMm[0]).toBe(218);
    expect(alignPartToBed(source, id, "front", 220, 2).parts[0].canonicalMesh.boundsMm.minMm[1]).toBe(2);
    expect(alignPartToBed(source, id, "back", 220, 2).parts[0].canonicalMesh.boundsMm.maxMm[1]).toBe(218);
  });
});

describe("arrangePartsOnBed", () => {
  it("两件逐行摆开：不重叠、都在床内、都垫底", () => {
    let assembly = boxAssembly(100, 80, 10, 500, 500, 50);
    assembly = appendAssemblyPart(assembly, {
      fileName: "b.stl",
      format: "stl",
      mesh: boxMesh(60, 40, 20, -100, -100, -5),
    });
    const arranged = arrangePartsOnBed(assembly, 220, 5);
    const [a, b] = arranged.parts;
    // 第一行放 100 宽后剩 105，第二件 60 宽同一行放得下
    expect(a.canonicalMesh.boundsMm.minMm).toEqual([5, 5, 0]);
    expect(b.canonicalMesh.boundsMm.minMm).toEqual([110, 5, 0]);
    for (const part of arranged.parts) {
      expect(part.canonicalMesh.boundsMm.maxMm[0]).toBeLessThanOrEqual(215);
      expect(part.canonicalMesh.boundsMm.maxMm[1]).toBeLessThanOrEqual(215);
    }
  });

  it("一行放不下时换行", () => {
    let assembly = boxAssembly(120, 50, 10);
    assembly = appendAssemblyPart(assembly, {
      fileName: "b.stl",
      format: "stl",
      mesh: boxMesh(120, 50, 10),
    });
    const arranged = arrangePartsOnBed(assembly, 220, 5);
    expect(arranged.parts[1].canonicalMesh.boundsMm.minMm).toEqual([5, 60, 0]);
  });

  it("整盘放不下就报错，不摆出一半", () => {
    let assembly = boxAssembly(200, 200, 10);
    assembly = appendAssemblyPart(assembly, {
      fileName: "b.stl",
      format: "stl",
      mesh: boxMesh(100, 100, 10),
    });
    expect(() => arrangePartsOnBed(assembly, 220, 5)).toThrow(/放不下/);
    expect(() => arrangePartsOnBed(boxAssembly(300, 10, 10), 220, 5)).toThrow(/比热床还大/);
  });
});