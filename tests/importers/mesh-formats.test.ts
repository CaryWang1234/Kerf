import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Assembly } from "../../lib/ir/types";
import { ImportError } from "../../lib/importers/common";
import { detectImportFormat, parseFile } from "../../lib/importers";
import { parseObj } from "../../lib/importers/obj";
import {
  tetraAsciiStl,
  tetraBinaryStl,
  tetraObj,
  tetraObjWithNormals,
  tetraOff,
  tetraPlyAscii,
  tetraPlyBinary,
} from "./fixtures";

function assemblyOf(name: string, bytes: ArrayBuffer): Promise<Assembly> {
  return parseFile({ name, arrayBuffer: async () => bytes });
}

function geometry(assembly: Assembly) {
  const part = assembly.parts[0];
  return {
    triangles: part.canonicalMesh.triangleCount,
    vertices: part.canonicalMesh.positions.length / 3,
    bounds: part.canonicalMesh.boundsMm,
    volumeCm3: Math.round(part.volumeCm3 * 1000) / 1000,
  };
}

function sampleBytes(fileName: string): ArrayBuffer {
  const buffer = readFileSync(fileURLToPath(new URL(`../../samples/${fileName}`, import.meta.url)));
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

function textBytes(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
}

describe("OBJ / PLY / OFF 与 STL 得到同一几何", () => {
  const expected = {
    triangles: 4,
    vertices: 4,
    bounds: { minMm: [0, 0, 0], maxMm: [10, 10, 10] },
    // 10mm 四面体 = 1000/6 mm³
    volumeCm3: 0.167,
  };

  it.each([
    ["obj", "tetra.obj", tetraObj],
    ["ply ascii", "tetra.ply", tetraPlyAscii],
    ["ply binary", "tetra.ply", tetraPlyBinary],
    ["off", "tetra.off", tetraOff],
  ] as const)("%s", async (_label, name, build) => {
    expect(geometry(await assemblyOf(name, build()))).toEqual(expected);
  });

  it("四面体 STL 作为基准一致", async () => {
    expect(geometry(await assemblyOf("tetra.stl", tetraBinaryStl()))).toEqual(expected);
    expect(geometry(await assemblyOf("tetra.stl", tetraAsciiStl()))).toEqual(expected);
  });
});

describe("格式识别", () => {
  it("无扩展名时按内容识别 obj / ply / off", () => {
    expect(detectImportFormat("model", tetraObj())).toBe("obj");
    expect(detectImportFormat("model", tetraPlyAscii())).toBe("ply");
    expect(detectImportFormat("model", tetraPlyBinary())).toBe("ply");
    expect(detectImportFormat("model", tetraOff())).toBe("off");
  });

  it("扩展名优先于内容嗅探（二进制 PLY 没有可读文本头）", () => {
    expect(detectImportFormat("model.PLY", tetraPlyBinary())).toBe("ply");
    expect(detectImportFormat("model.off", textBytes("内容已损坏"))).toBe("off");
  });

  it("带逐顶点颜色的 COFF 明确拒绝", () => {
    const bytes = textBytes("COFF\n4 4 0\n");
    const error = capture(() => detectImportFormat("model", bytes));
    expect(error.code).toBe("unsupported_format");
    expect(error.hint).toContain("纯 OFF");
  });
});

describe("解析细节", () => {
  it("OBJ 支持 v/vt/vn 组合与负索引", async () => {
    const assembly = await assemblyOf("tetra.obj", tetraObjWithNormals());
    const mesh = assembly.parts[0].canonicalMesh;
    expect(mesh.boundsMm).toEqual({ minMm: [0, 0, 0], maxMm: [10, 10, 10] });
    // 面 1//1 2//1 3//1 与 f -1 -2 -3（相对索引，覆盖第 4 个顶点）合起来引用全部 4 顶点
    expect(mesh.positions.length / 3).toBe(4);
  });

  it("二进制 PLY 的面级额外属性被正确跳过", async () => {
    const assembly = await assemblyOf("tetra.ply", tetraPlyBinary());
    expect(assembly.parts[0].canonicalMesh.triangleCount).toBe(4);
  });

  it("OBJ 面索引越界给出可执行的提示", () => {
    const text = "v 0 0 0\nv 1 0 0\nf 1 2 9\n";
    const error = capture(() => parseObj(text, "bad.obj"));
    expect(error.code).toBe("invalid_obj");
    expect(error.hint).toContain("截断");
  });
});

describe("仓库里的真实样例", () => {
  it.each(["cube-10mm.stl", "cube-10mm.obj", "cube-10mm.ply", "cube-10mm.off"] as const)(
    "%s 导入后是 10mm 立方体",
    async (fileName) => {
      const assembly = await assemblyOf(fileName, sampleBytes(fileName));
      const part = assembly.parts[0];
      expect(part.canonicalMesh.boundsMm.maxMm).toEqual([10, 10, 10]);
      expect(part.canonicalMesh.triangleCount).toBe(12);
      expect(Math.round(part.volumeCm3 * 100) / 100).toBe(1);
    },
  );

  it("GLB 样例与网格样例同名同尺寸（单位换算后）", async () => {
    const glb = await assemblyOf("cube-10mm.glb", sampleBytes("cube-10mm.glb"));
    const obj = await assemblyOf("cube-10mm.obj", sampleBytes("cube-10mm.obj"));
    expect(glb.parts[0].canonicalMesh.boundsMm).toEqual(obj.parts[0].canonicalMesh.boundsMm);
  });
});

function capture(run: () => unknown): ImportError {
  try {
    run();
  } catch (error) {
    if (error instanceof ImportError) return error;
    throw error;
  }
  throw new Error("预期抛出 ImportError，但没有抛出");
}
