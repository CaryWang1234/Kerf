import { beforeEach, describe, expect, it } from "vitest";
import {
  buildAssemblyFromMesh,
  partSizeMm,
  scaleAssemblyPart,
  weldMesh,
} from "../../lib/importers/common";
import type { Assembly } from "../../lib/ir/types";
import {
  applyWorkbenchEdit,
  getUndoDepth,
  getWorkbench,
  setWorkbenchAssembly,
  undoWorkbenchEdit,
} from "../../lib/workbench";
import { TETRA_TRIANGLES } from "../importers/fixtures";

function tetraAssembly(): Assembly {
  const values: number[] = [];
  for (const t of TETRA_TRIANGLES) values.push(...t.a, ...t.b, ...t.c);
  return buildAssemblyFromMesh({
    fileName: "tetra.stl",
    format: "stl",
    mesh: weldMesh(Float32Array.from(values)),
  });
}

describe("几何编辑撤销栈", () => {
  beforeEach(() => {
    setWorkbenchAssembly(tetraAssembly(), "import");
  });

  it("编辑压栈、撤销回退到编辑前", () => {
    const base = getWorkbench().assembly!;
    const scaled = scaleAssemblyPart(base, base.parts[0].id, 10);
    applyWorkbenchEdit(scaled, "import");
    expect(getUndoDepth()).toBe(1);
    expect(partSizeMm(getWorkbench().assembly!.parts[0])).toEqual([100, 100, 100]);

    expect(undoWorkbenchEdit()).toBe(true);
    expect(getUndoDepth()).toBe(0);
    expect(partSizeMm(getWorkbench().assembly!.parts[0])).toEqual([10, 10, 10]);
  });

  it("连续编辑可逐层撤销", () => {
    const base = getWorkbench().assembly!;
    applyWorkbenchEdit(scaleAssemblyPart(base, base.parts[0].id, 2), "import");
    const mid = getWorkbench().assembly!;
    applyWorkbenchEdit(scaleAssemblyPart(mid, mid.parts[0].id, 5), "import");
    expect(getUndoDepth()).toBe(2);
    expect(partSizeMm(getWorkbench().assembly!.parts[0])).toEqual([100, 100, 100]);
    undoWorkbenchEdit();
    expect(partSizeMm(getWorkbench().assembly!.parts[0])).toEqual([20, 20, 20]);
    undoWorkbenchEdit();
    expect(partSizeMm(getWorkbench().assembly!.parts[0])).toEqual([10, 10, 10]);
    expect(undoWorkbenchEdit()).toBe(false);
  });

  it("整份替换（导入/渲染）清空撤销栈", () => {
    const base = getWorkbench().assembly!;
    applyWorkbenchEdit(scaleAssemblyPart(base, base.parts[0].id, 2), "import");
    expect(getUndoDepth()).toBe(1);
    setWorkbenchAssembly(tetraAssembly(), "import");
    expect(getUndoDepth()).toBe(0);
    expect(undoWorkbenchEdit()).toBe(false);
  });
});