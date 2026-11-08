import { describe, expect, it } from "vitest";
import {
  appendAssemblyPart,
  buildAssemblyFromMesh,
  removeAssemblyPart,
  weldMesh,
  type RawMesh,
} from "../../lib/importers/common";
import { TETRA_TRIANGLES } from "./fixtures";

function tetraMesh(): RawMesh {
  const values: number[] = [];
  for (const t of TETRA_TRIANGLES) values.push(...t.a, ...t.b, ...t.c);
  return weldMesh(Float32Array.from(values));
}

function twoPartAssembly() {
  const first = buildAssemblyFromMesh({ fileName: "a.stl", format: "stl", mesh: tetraMesh() });
  return appendAssemblyPart(first, { fileName: "b.stl", format: "stl", mesh: tetraMesh() });
}

describe("removeAssemblyPart", () => {
  it("移除指定零件与其实例", () => {
    const assembly = twoPartAssembly();
    const removed = removeAssemblyPart(assembly, assembly.parts[1].id);
    expect(removed.parts.map((part) => part.name)).toEqual(["a"]);
    expect(removed.instances).toHaveLength(1);
    expect(removed.instances[0].partId).toBe(removed.parts[0].id);
  });

  it("只剩一个零件时拒绝移除（避免就地卸载视口）", () => {
    const assembly = buildAssemblyFromMesh({ fileName: "a.stl", format: "stl", mesh: tetraMesh() });
    expect(() => removeAssemblyPart(assembly, assembly.parts[0].id)).toThrow(/至少/);
  });

  it("找不到零件时报错", () => {
    const assembly = twoPartAssembly();
    expect(() => removeAssemblyPart(assembly, "missing")).toThrow(/没有这个零件/);
  });

  it("不改动传入装配（纯函数）", () => {
    const assembly = twoPartAssembly();
    removeAssemblyPart(assembly, assembly.parts[0].id);
    expect(assembly.parts).toHaveLength(2);
    expect(assembly.instances).toHaveLength(2);
  });
});