import { describe, expect, it } from "vitest";
import { buildWorkbenchContext, contextFingerprint } from "../../lib/ai/context";
import { buildAssemblyFromMesh } from "../../lib/importers/common";
import type { WorkbenchSnapshot } from "../../lib/workbench";

const assembly = buildAssemblyFromMesh({
  fileName: "bracket.stl",
  format: "stl",
  mesh: {
    positions: Float32Array.from([0, 0, 0, 10, 0, 0, 0, 20, 0, 0, 0, 30]),
    indices: Uint32Array.from([0, 1, 2, 0, 1, 3]),
  },
});

const EMPTY: WorkbenchSnapshot = { assembly: null, origin: null, scad: null, bom: null, ui: null };

describe("buildWorkbenchContext", () => {
  it("空工作台报 empty 而不是编造状态", () => {
    const context = buildWorkbenchContext(EMPTY);
    expect(context.page).toBe("empty");
    expect(context.assembly).toBeNull();
    expect(context.params).toEqual([]);
    expect(context.bom).toBeNull();
    expect(typeof context.updatedAt).toBe("number");
  });

  it("导入件没有 SCAD 也能被 AI 看见（补上原来的盲区）", () => {
    const context = buildWorkbenchContext({
      ...EMPTY,
      assembly,
      origin: "import",
      ui: { page: "preview", phase: "ready" },
    });
    expect(context.page).toBe("preview");
    expect(context.origin).toBe("import");
    expect(context.modelName).toBe("bracket");
    expect(context.assembly).toMatchObject({ parts: 1, instances: 1, triangles: 2 });
    expect(context.assembly?.sizeMm).toEqual([10, 20, 30]);
  });

  it("BOM 按需打印/需采购分流", () => {
    const context = buildWorkbenchContext({
      ...EMPTY,
      bom: {
        title: "bracket",
        images: [],
        rows: [
          { no: 1, name: "主体", kind: "print", qty: 2 },
          { no: 2, name: "M3 垫片", kind: "purchase", qty: 4 },
        ],
      },
    });
    expect(context.bom?.printable).toEqual([{ name: "主体", qty: 2 }]);
    expect(context.bom?.purchased).toEqual([{ name: "M3 垫片", qty: 4 }]);
  });

  it("参数优先取页面发布的完整定义，否则回落到 scad.values", () => {
    const scad = { modelName: "phone-holder.scad", source: "x = 1; // [0:9]\n", values: { x: 1 } };
    const fallback = buildWorkbenchContext({ ...EMPTY, scad, origin: "model" });
    expect(fallback.params).toEqual([{ name: "x", value: 1 }]);

    const rich = buildWorkbenchContext({
      ...EMPTY,
      scad,
      ui: { page: "model", params: [{ name: "x", value: 4, min: 0, max: 9 }] },
    });
    expect(rich.params).toEqual([{ name: "x", value: 4, min: 0, max: 9 }]);
  });

  it("快照只送摘要，源码与网格不外传", () => {
    const serialized = JSON.stringify(
      buildWorkbenchContext({
        ...EMPTY,
        assembly,
        scad: { modelName: "big.scad", source: "cube(1000);\n".repeat(500), values: {} },
        ui: { page: "model" },
      }),
    );
    expect(serialized).not.toContain("cube(1000)");
    expect(serialized.length).toBeLessThan(20_000);
  });

  it("指纹忽略时间戳，内容变了才重发", () => {
    const first = buildWorkbenchContext({ ...EMPTY, assembly, ui: { page: "model", phase: "ready" } });
    const second = buildWorkbenchContext({ ...EMPTY, assembly, ui: { page: "model", phase: "ready" } });
    expect(contextFingerprint(first)).toBe(contextFingerprint(second));

    const third = buildWorkbenchContext({ ...EMPTY, assembly, ui: { page: "model", phase: "error" } });
    expect(contextFingerprint(third)).not.toBe(contextFingerprint(first));
  });
});
