import { describe, expect, it } from "vitest";
import { AssemblySchema } from "../../lib/ir/types";
import { ImportError } from "../../lib/importers/common";
import { importStl, parseStl } from "../../lib/importers/stl";
import { tetraAsciiStl, tetraBinaryStl } from "./fixtures";

function captureImportError(run: () => unknown): ImportError {
  try {
    run();
  } catch (error) {
    if (error instanceof ImportError) return error;
    throw error;
  }
  throw new Error("预期抛出 ImportError，但没有抛出");
}

describe("parseStl", () => {
  it("解析二进制 STL 并焊接共享顶点", () => {
    const parsed = parseStl(tetraBinaryStl());

    expect(parsed.encoding).toBe("binary");
    expect(parsed.triangleCount).toBe(4);
    expect(parsed.mesh.indices).toHaveLength(12);
    // 4 个面共享 4 个顶点
    expect(parsed.mesh.positions).toHaveLength(4 * 3);
    expect(parsed.mesh.indices.every((index) => index < 4)).toBe(true);

    const xs = parsed.mesh.positions.filter((_, index) => index % 3 === 0);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(10, 6);
  });

  it("解析 ASCII STL，结果与二进制一致", () => {
    const binary = parseStl(tetraBinaryStl());
    const ascii = parseStl(tetraAsciiStl());

    expect(ascii.encoding).toBe("ascii");
    expect(ascii.triangleCount).toBe(binary.triangleCount);
    expect(Array.from(ascii.mesh.positions)).toEqual(Array.from(binary.mesh.positions));
    expect(Array.from(ascii.mesh.indices)).toEqual(Array.from(binary.mesh.indices));
  });

  it("空文件抛 empty_file", () => {
    const error = captureImportError(() => parseStl(new ArrayBuffer(0)));
    expect(error.code).toBe("empty_file");
  });

  it("无法识别的字节抛 invalid_stl", () => {
    const error = captureImportError(() => parseStl(new ArrayBuffer(32)));
    expect(error.code).toBe("invalid_stl");
  });
});

describe("importStl", () => {
  it("输出通过 Zod 校验的 Assembly，单位为 mm 且 qty=1", async () => {
    const assembly = await importStl(tetraBinaryStl(), "tetra.stl");

    expect(AssemblySchema.safeParse(assembly).success).toBe(true);
    expect(assembly.units).toBe("mm");
    expect(assembly.up).toBe("Z");
    expect(assembly.parts).toHaveLength(1);
    expect(assembly.instances).toHaveLength(1);
    expect(assembly.instances[0].qty).toBe(1);
    expect(assembly.instances[0].transform).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

    const part = assembly.parts[0];
    expect(part.name).toBe("tetra");
    expect(part.activeKernel).toBeNull();
    expect(part.canonicalMesh.triangleCount).toBe(4);
    expect(part.canonicalMesh.boundsMm.minMm).toEqual([0, 0, 0]);
    expect(part.canonicalMesh.boundsMm.maxMm).toEqual([10, 10, 10]);
    expect(part.volumeCm3).toBeCloseTo(1000 / 6 / 1000, 4);
    expect(part.provenance).toMatchObject({
      kind: "import",
      editable: false,
      regenerable: false,
    });
    expect(part.printability.status).toBe("unchecked");
    expect(part.printability.manifold).toBeNull();
  });
});
