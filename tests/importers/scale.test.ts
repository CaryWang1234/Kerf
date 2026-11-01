import { describe, expect, it } from "vitest";
import {
  appendAssemblyPart,
  buildAssemblyFromMesh,
  partSizeMm,
  scaleAssemblyPart,
  weldMesh,
} from "../../lib/importers/common";
import { TETRA_TRIANGLES } from "./fixtures";

/** 10×10×10 四面体：体积 1000/6 mm³ = 1/6 cm³ */
function tetraMesh() {
  const values: number[] = [];
  for (const t of TETRA_TRIANGLES) values.push(...t.a, ...t.b, ...t.c);
  return weldMesh(Float32Array.from(values));
}

function tetraAssembly(name = "tetra.stl") {
  return buildAssemblyFromMesh({ fileName: name, format: "stl", mesh: tetraMesh() });
}

describe("partSizeMm", () => {
  it("由 boundsMm 派生三边", () => {
    expect(partSizeMm(tetraAssembly().parts[0])).toEqual([10, 10, 10]);
  });
});

describe("scaleAssemblyPart", () => {
  it("三边按系数放大，体积按立方放大", () => {
    const source = tetraAssembly();
    const scaled = scaleAssemblyPart(source, source.parts[0].id, 10);
    expect(partSizeMm(scaled.parts[0])).toEqual([100, 100, 100]);
    expect(scaled.parts[0].volumeCm3).toBeCloseTo(1000 / 6, 6);
  });

  it("缩小同样成立，且不改三角形数量与索引", () => {
    const source = tetraAssembly();
    const scaled = scaleAssemblyPart(source, source.parts[0].id, 0.1);
    expect(partSizeMm(scaled.parts[0])).toEqual([1, 1, 1]);
    expect(scaled.parts[0].canonicalMesh.triangleCount).toBe(4);
    expect(Array.from(scaled.parts[0].canonicalMesh.indices)).toEqual(
      Array.from(source.parts[0].canonicalMesh.indices),
    );
  });

  it("缩放结果写进顶点而不是 instance.transform", () => {
    const source = tetraAssembly();
    const scaled = scaleAssemblyPart(source, source.parts[0].id, 2);
    expect(Array.from(scaled.parts[0].canonicalMesh.positions)).toEqual(
      Array.from(source.parts[0].canonicalMesh.positions, (v) => v * 2),
    );
    expect(scaled.instances[0].transform).toEqual(source.instances[0].transform);
  });

  it("provenance.lineage 追加可追溯记录", () => {
    const source = tetraAssembly();
    const scaled = scaleAssemblyPart(source, source.parts[0].id, 3);
    expect(scaled.parts[0].provenance.lineage).toEqual(["stl:tetra.stl", "scale:3"]);
  });

  it("多零件时只改指定的那一个", () => {
    const first = tetraAssembly("a.stl");
    const two = appendAssemblyPart(first, { fileName: "b.stl", format: "stl", mesh: tetraMesh() });
    const [a, b] = two.parts;
    const scaled = scaleAssemblyPart(two, b.id, 5);
    expect(partSizeMm(scaled.parts[0])).toEqual([10, 10, 10]);
    expect(partSizeMm(scaled.parts[1])).toEqual([50, 50, 50]);
    expect(scaled.parts[0].provenance.lineage).toEqual(a.provenance.lineage);
    expect(scaled.parts[1].volumeCm3).toBeCloseTo(125 / 6, 6);
  });

  it.each([0, -1, Number.NaN, Infinity])("拒绝非法系数 %p", (factor) => {
    const source = tetraAssembly();
    expect(() => scaleAssemblyPart(source, source.parts[0].id, factor)).toThrow(
      /缩放系数必须是正的有限数/,
    );
  });

  it("拒绝不存在的零件", () => {
    const source = tetraAssembly();
    expect(() => scaleAssemblyPart(source, "missing-part", 2)).toThrow(/没有这个零件/);
  });

  it("不改动传入的装配（纯函数）", () => {
    const source = tetraAssembly();
    const before = Array.from(source.parts[0].canonicalMesh.positions);
    scaleAssemblyPart(source, source.parts[0].id, 10);
    expect(Array.from(source.parts[0].canonicalMesh.positions)).toEqual(before);
    expect(partSizeMm(source.parts[0])).toEqual([10, 10, 10]);
  });
});
