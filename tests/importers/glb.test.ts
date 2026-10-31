import { describe, expect, it } from "vitest";
import { AssemblySchema } from "../../lib/ir/types";
import { ImportError } from "../../lib/importers/common";
import { importGlb, parseGlb } from "../../lib/importers/glb";
import { buildGlbFile, triangleGlb } from "./fixtures";

function captureImportError(run: () => unknown): ImportError {
  try {
    run();
  } catch (error) {
    if (error instanceof ImportError) return error;
    throw error;
  }
  throw new Error("预期抛出 ImportError，但没有抛出");
}

describe("parseGlb", () => {
  it("烘焙父平移 + 子缩放，并把米/Y-up 转成 mm/Z-up", () => {
    const parsed = parseGlb(triangleGlb());

    expect(parsed.triangleCount).toBe(1);
    expect(parsed.nodeCount).toBe(2);
    expect(parsed.mesh.positions).toHaveLength(9);

    // glTF 顶点 (0,0,0)、(0.01,0,0)、(0,0.02,0.03)
    // 子节点 ×2，父节点平移 (0.005,0,0)，再 (x,−z,y)×1000
    const xs = Array.from(parsed.mesh.positions.filter((_, index) => index % 3 === 0)).sort((a, b) => a - b);
    const ys = Array.from(parsed.mesh.positions.filter((_, index) => index % 3 === 1)).sort((a, b) => a - b);
    const zs = Array.from(parsed.mesh.positions.filter((_, index) => index % 3 === 2)).sort((a, b) => a - b);

    expect(xs).toEqual([5, 5, 25]);
    expect(ys).toEqual([-60, 0, 0]);
    expect(zs).toEqual([0, 0, 40]);
  });

  it("拒绝 Draco 压缩", () => {
    const glb = buildGlbFile({
      asset: { version: "2.0" },
      extensionsRequired: ["KHR_draco_mesh_compression"],
    });
    const error = captureImportError(() => parseGlb(glb));
    expect(error.code).toBe("unsupported_glb_feature");
    expect(error.message).toContain("Draco");
  });

  it("拒绝外部 .bin 引用", () => {
    const glb = triangleGlb({ bufferUri: "triangle.bin" });
    const error = captureImportError(() => parseGlb(glb));
    expect(error.code).toBe("unsupported_glb_feature");
  });

  it("非 GLB 字节抛 invalid_glb", () => {
    const error = captureImportError(() => parseGlb(new ArrayBuffer(16)));
    expect(error.code).toBe("invalid_glb");
  });
});

describe("importGlb", () => {
  it("输出通过 Zod 校验的 Assembly，包围盒按 mm 计算", async () => {
    const assembly = await importGlb(triangleGlb(), "triangle.glb");

    expect(AssemblySchema.safeParse(assembly).success).toBe(true);
    expect(assembly.units).toBe("mm");
    expect(assembly.parts).toHaveLength(1);

    const part = assembly.parts[0];
    expect(part.name).toBe("triangle");
    expect(part.canonicalMesh.boundsMm.minMm).toEqual([5, -60, 0]);
    expect(part.canonicalMesh.boundsMm.maxMm).toEqual([25, 0, 40]);
    expect(part.provenance.lineage).toEqual(["glb:triangle.glb"]);
    expect(part.activeKernel).toBeNull();
    expect(assembly.instances[0].qty).toBe(1);
  });
});
