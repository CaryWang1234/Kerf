import { describe, expect, it } from "vitest";

import { appendAssemblyPart, buildAssemblyFromMesh } from "@/lib/importers/common";
import {
  assemblyPrintableItems,
  bomSnippetForFastener,
  printableRowNumbers,
} from "@/lib/bom/rows";

function pointMesh(x = 0, y = 0, z = 0) {
  return { positions: new Float32Array([x, y, z]), indices: new Uint32Array([0, 0, 0]) };
}

describe("assemblyPrintableItems", () => {
  it("按零件名合并，数量为 Instance.qty 之和", () => {
    const base = buildAssemblyFromMesh({ fileName: "外壳", format: "scad", mesh: pointMesh() });
    const merged = appendAssemblyPart(base, {
      fileName: "外壳.scad",
      format: "scad",
      mesh: pointMesh(1, 1, 1),
    });
    const items = assemblyPrintableItems(merged);
    const shell = items.find((item) => item.name === "外壳");
    expect(shell).toBeDefined();
    expect(shell!.qty).toBe(2);
  });

  it("不同名零件各自成行", () => {
    const base = buildAssemblyFromMesh({ fileName: "外壳", format: "scad", mesh: pointMesh() });
    const merged = appendAssemblyPart(base, {
      fileName: "盖板.scad",
      format: "scad",
      mesh: pointMesh(2, 2, 2),
    });
    const items = assemblyPrintableItems(merged);
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.name)).toEqual(["外壳", "盖板"]);
  });
});

describe("printableRowNumbers", () => {
  it("只取需打印区块并保留行号", () => {
    const rows = [
      { no: 1, name: "外壳", kind: "print" as const, qty: 1 },
      { no: 2, name: "盖板", kind: "print" as const, qty: 2 },
      { no: 3, name: "M3 内六角圆柱头螺钉", kind: "purchase" as const, qty: 4 },
    ];
    const map = printableRowNumbers(rows);
    expect(map.get("外壳")).toBe(1);
    expect(map.get("盖板")).toBe(2);
    expect(map.has("M3 内六角圆柱头螺钉")).toBe(false);
  });
});

describe("bomSnippetForFastener", () => {
  it("生成带尺寸注释的 bom() 调用", () => {
    const snippet = bomSnippetForFastener({
      title: "M3 内六角圆柱头螺钉",
      standard: "ISO 4762",
      threadPitchMm: 0.5,
      qty: 4,
    });
    expect(snippet).toContain("// M3 内六角圆柱头螺钉 · ISO 4762 · 螺距 0.5mm");
    expect(snippet).toContain('bom("M3 内六角圆柱头螺钉", qty=4);');
  });

  it("数量缺省为 1 且不小于 1", () => {
    expect(bomSnippetForFastener({ title: "M3" })).toContain("qty=1");
    expect(bomSnippetForFastener({ title: "M3", qty: -2 })).toContain("qty=1");
  });
});
