import { describe, expect, it } from "vitest";
import {
  buildAssemblyFromMesh,
  scaleAssemblyPart,
  seatPartOnBed,
  weldMesh,
} from "../../lib/importers/common";
import type { Assembly } from "../../lib/ir/types";
import {
  assemblyFingerprint,
  getWorkbench,
  setWorkbenchAssembly,
  setWorkbenchJob,
} from "../../lib/workbench";
import { TETRA_TRIANGLES } from "../importers/fixtures";

function tetraAssembly(zOffset = 0): Assembly {
  const soup: number[] = [];
  for (const triangle of TETRA_TRIANGLES) {
    for (const vertex of [triangle.a, triangle.b, triangle.c]) {
      soup.push(vertex[0], vertex[1], vertex[2] + zOffset);
    }
  }
  return buildAssemblyFromMesh({
    fileName: "tetra.stl",
    format: "stl",
    mesh: weldMesh(Float32Array.from(soup)),
  });
}

describe("assemblyFingerprint", () => {
  it("同一份装配给出同一指纹", () => {
    const assembly = tetraAssembly();
    expect(assemblyFingerprint(assembly)).toBe(assemblyFingerprint(assembly));
  });

  it("缩放后指纹变化（缩放保留 Assembly.id，只看 id 会漏）", () => {
    const assembly = tetraAssembly();
    const scaled = scaleAssemblyPart(assembly, assembly.parts[0].id, 10);
    expect(scaled.id).toBe(assembly.id);
    expect(assemblyFingerprint(scaled)).not.toBe(assemblyFingerprint(assembly));
  });

  it("垫底后指纹变化", () => {
    const assembly = tetraAssembly(-4);
    const seated = seatPartOnBed(assembly, assembly.parts[0].id);
    expect(assemblyFingerprint(seated)).not.toBe(assemblyFingerprint(assembly));
  });

  it("份数变化也算换了盘", () => {
    const assembly = tetraAssembly();
    const three = {
      ...assembly,
      instances: assembly.instances.map((instance) => ({ ...instance, qty: 3 })),
    };
    expect(assemblyFingerprint(three)).not.toBe(assemblyFingerprint(assembly));
    expect(assemblyFingerprint(three)).toContain("#3");
  });
});

describe("工作台里的一盘结果", () => {
  it("换零件不会顺手清掉 job，是否过期交给指纹判定", () => {
    const first = tetraAssembly();
    setWorkbenchAssembly(first, "import");
    setWorkbenchJob({
      fingerprint: assemblyFingerprint(first),
      plate: null,
      slice: null,
      updatedAt: 1,
    });
    // 几何相同的新装配仍算同一盘（换了文件名但还是那块料）
    const sameShape = tetraAssembly();
    setWorkbenchAssembly(sameShape, "import");
    expect(getWorkbench().job?.fingerprint).toBe(assemblyFingerprint(sameShape));

    const bigger = scaleAssemblyPart(first, first.parts[0].id, 2);
    setWorkbenchAssembly(bigger, "import");
    expect(getWorkbench().job).not.toBeNull();
    expect(getWorkbench().job?.fingerprint).not.toBe(assemblyFingerprint(bigger));
    setWorkbenchJob(null);
    setWorkbenchAssembly(null);
  });
});
