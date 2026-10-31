import { describe, expect, it } from "vitest";
import type { Assembly } from "../../lib/ir/types";
import { ImportError } from "../../lib/importers/common";
import { detectImportFormat, parseFile } from "../../lib/importers";
import { tetraBinaryStl, triangleGlb } from "./fixtures";

function captureImportError(run: () => unknown): ImportError {
  try {
    run();
  } catch (error) {
    if (error instanceof ImportError) return error;
    throw error;
  }
  throw new Error("预期抛出 ImportError，但没有抛出");
}

/** 只保留结构（键 + 类型），忽略具体数值 */
function shapeOf(value: unknown): unknown {
  if (value === null) return "null";
  if (value instanceof Date) return "Date";
  if (ArrayBuffer.isView(value)) return value.constructor.name;
  if (Array.isArray(value)) return value.length > 0 ? [shapeOf(value[0])] : ["empty"];
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, shapeOf(record[key])]),
    );
  }
  return typeof value;
}

function withoutProvenance(assembly: Assembly): unknown {
  return {
    ...assembly,
    parts: assembly.parts.map((part) => {
      const { provenance: _provenance, ...rest } = part;
      return rest;
    }),
  };
}

describe("detectImportFormat", () => {
  it("按扩展名识别 STL", () => {
    expect(detectImportFormat("part.stl", tetraBinaryStl())).toBe("stl");
  });

  it("GLB 魔数优先于扩展名", () => {
    expect(detectImportFormat("part.bin", triangleGlb())).toBe("glb");
    expect(detectImportFormat("part.STL", triangleGlb())).toBe("glb");
  });

  it(".gltf 与 .3mf 抛 unsupported_format", () => {
    expect(captureImportError(() => detectImportFormat("part.gltf", new ArrayBuffer(4))).code).toBe(
      "unsupported_format",
    );
    expect(captureImportError(() => detectImportFormat("part.3mf", new ArrayBuffer(4))).code).toBe(
      "unsupported_format",
    );
  });
});

describe("parseFile", () => {
  it("统一的 Assembly 结构：STL 与 GLB 除 provenance 外完全一致", async () => {
    const stlAssembly = await parseFile({
      name: "tetra.stl",
      arrayBuffer: async () => tetraBinaryStl(),
    });
    const glbAssembly = await parseFile({
      name: "triangle.glb",
      arrayBuffer: async () => triangleGlb(),
    });

    expect(shapeOf(withoutProvenance(glbAssembly))).toEqual(shapeOf(withoutProvenance(stlAssembly)));
  });

  it("空文件抛 empty_file", async () => {
    await expect(
      parseFile({ name: "empty.stl", arrayBuffer: async () => new ArrayBuffer(0) }),
    ).rejects.toMatchObject({ name: "ImportError", code: "empty_file" });
  });

  it("无扩展名时按内容识别 STL", async () => {
    const assembly = await parseFile({
      name: "model",
      arrayBuffer: async () => tetraBinaryStl(),
    });
    expect(assembly.name).toBe("model");
  });
});
