import { describe, expect, it } from "vitest";
import {
  appendAssemblyPart,
  buildAssemblyFromMesh,
  markSimplified,
  partBottomZMm,
  seatPartOnBed,
  weldMesh,
  type RawMesh,
} from "../../lib/importers/common";
import type { Assembly } from "../../lib/ir/types";
import { TETRA_TRIANGLES } from "./fixtures";

/** 10mm 四面体整体沿 Z 平移，模拟扫描件/雕刻件带来的任意 Z 偏移 */
function tetraMesh(zOffset: number): RawMesh {
  const soup: number[] = [];
  for (const triangle of TETRA_TRIANGLES) {
    for (const vertex of [triangle.a, triangle.b, triangle.c]) {
      soup.push(vertex[0], vertex[1], vertex[2] + zOffset);
    }
  }
  return weldMesh(Float32Array.from(soup));
}

function assemblyWith(zOffset: number): Assembly {
  return buildAssemblyFromMesh({ fileName: "tetra.stl", format: "stl", mesh: tetraMesh(zOffset) });
}

describe("seatPartOnBed", () => {
  it("沉到床下的零件垫底后底部恰好 Z=0", () => {
    const assembly = assemblyWith(-4);
    const seated = seatPartOnBed(assembly, assembly.parts[0].id);
    const part = seated.parts[0];
    expect(partBottomZMm(part)).toBe(0);
    expect(part.canonicalMesh.boundsMm.maxMm[2]).toBeCloseTo(10, 6);
  });

  it("悬空的零件往下落到床面", () => {
    const assembly = assemblyWith(3.5);
    const seated = seatPartOnBed(assembly, assembly.parts[0].id);
    expect(partBottomZMm(seated.parts[0])).toBe(0);
    expect(seated.parts[0].provenance.lineage.at(-1)).toBe("seat:-3.5");
  });

  it("只平移 Z：XY、面数、体积都不动", () => {
    const assembly = assemblyWith(-4);
    const seated = seatPartOnBed(assembly, assembly.parts[0].id);
    const before = assembly.parts[0];
    const after = seated.parts[0];
    expect(after.canonicalMesh.indices).toBe(before.canonicalMesh.indices);
    expect(after.canonicalMesh.triangleCount).toBe(before.canonicalMesh.triangleCount);
    expect(after.volumeCm3).toBeCloseTo(before.volumeCm3, 10);
    for (let offset = 0; offset < after.canonicalMesh.positions.length; offset += 3) {
      expect(after.canonicalMesh.positions[offset]).toBe(before.canonicalMesh.positions[offset]);
      expect(after.canonicalMesh.positions[offset + 1]).toBe(
        before.canonicalMesh.positions[offset + 1],
      );
    }
  });

  it("垫底事实写进 lineage，来源文件名仍在第一位", () => {
    const assembly = assemblyWith(-4);
    const seated = seatPartOnBed(assembly, assembly.parts[0].id);
    const lineage = seated.parts[0].provenance.lineage;
    expect(lineage[0]).toBe("stl:tetra.stl");
    expect(lineage.at(-1)).toBe("seat:4");
  });

  it("已经在床面上时原样返回，不留 lineage 痕迹", () => {
    const assembly = assemblyWith(0);
    const seated = seatPartOnBed(assembly, assembly.parts[0].id);
    expect(seated).toBe(assembly);
    expect(seated.parts[0].provenance.lineage).toHaveLength(1);
  });

  it("多零件装配只垫选中的那个", () => {
    const base = assemblyWith(-4);
    const two = appendAssemblyPart(base, {
      fileName: "float.stl",
      format: "stl",
      mesh: tetraMesh(20),
    });
    expect(partBottomZMm(two.parts[1])).toBe(20);

    const seated = seatPartOnBed(two, two.parts[0].id);
    expect(partBottomZMm(seated.parts[0])).toBe(0);
    expect(partBottomZMm(seated.parts[1])).toBe(20);
    expect(seated.parts[1].canonicalMesh.positions).toBe(two.parts[1].canonicalMesh.positions);
    expect(seated.parts[1].provenance.lineage).toEqual(two.parts[1].provenance.lineage);
  });

  it("输入装配不被改写", () => {
    const assembly = assemblyWith(-4);
    const snapshot = Array.from(assembly.parts[0].canonicalMesh.positions);
    seatPartOnBed(assembly, assembly.parts[0].id);
    expect(Array.from(assembly.parts[0].canonicalMesh.positions)).toEqual(snapshot);
    expect(assembly.parts[0].canonicalMesh.boundsMm.minMm[2]).toBe(-4);
  });

  it("零件不存在时拒绝而不是静默", () => {
    const assembly = assemblyWith(-4);
    expect(() => seatPartOnBed(assembly, "no-such-part")).toThrowError(/装配里没有这个零件/);
  });
});

describe("markSimplified", () => {
  it("把减面前后面数记进 lineage 且不动几何", () => {
    const assembly = assemblyWith(0);
    const canonical = assembly.parts[0].canonicalMesh;
    const marked = markSimplified(assembly, {
      mesh: { positions: canonical.positions, indices: canonical.indices },
      simplified: true,
      originalTriangleCount: 520_200,
    });
    expect(marked.parts[0].provenance.lineage.at(-1)).toBe("simplify:520200:4");
    expect(marked.parts[0].canonicalMesh.positions).toBe(canonical.positions);
  });
});
