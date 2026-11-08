import { describe, expect, it } from "vitest";
import { buildAssemblyFromMesh, weldMesh, IDENTITY_MAT4 } from "../../lib/importers/common";
import { encodeAssemblyStl } from "../../lib/export/stl";
import { TETRA_TRIANGLES } from "../importers/fixtures";
import type { Mat4 } from "../../lib/ir/types";

function tetraAssembly() {
  const values: number[] = [];
  for (const t of TETRA_TRIANGLES) values.push(...t.a, ...t.b, ...t.c);
  return buildAssemblyFromMesh({
    fileName: "tetra.stl",
    format: "stl",
    mesh: weldMesh(Float32Array.from(values)),
  });
}

function readStl(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  const triangles: number[][] = [];
  let offset = 84;
  for (let t = 0; t < count; t++) {
    const verts: number[] = [];
    for (let v = 0; v < 3; v++) {
      verts.push(
        view.getFloat32(offset + 12 + v * 12, true),
        view.getFloat32(offset + 16 + v * 12, true),
        view.getFloat32(offset + 20 + v * 12, true),
      );
    }
    triangles.push(verts);
    offset += 50;
  }
  return { count, triangles, byteLength: bytes.byteLength };
}

describe("encodeAssemblyStl", () => {
  it("二进制头与面数正确，字节数=84+50n", () => {
    const { count, byteLength } = readStl(encodeAssemblyStl(tetraAssembly()));
    expect(count).toBe(4);
    expect(byteLength).toBe(84 + 4 * 50);
  });

  it("顶点按 mm 原样导出", () => {
    const { triangles } = readStl(encodeAssemblyStl(tetraAssembly()));
    expect(triangles[0].slice(0, 3)).toEqual([0, 0, 0]);
  });

  it("应用 instance.transform（平移烘进导出顶点）", () => {
    const assembly = tetraAssembly();
    const translate: Mat4 = [...IDENTITY_MAT4] as Mat4;
    translate[12] = 100;
    translate[13] = 0;
    translate[14] = 0;
    const moved = { ...assembly, instances: [{ ...assembly.instances[0], transform: translate }] };
    const { triangles } = readStl(encodeAssemblyStl(moved));
    expect(triangles[0][0]).toBeCloseTo(100, 5);
  });

  it("多 instance 各导出一次，qty 不重复几何", () => {
    const assembly = tetraAssembly();
    const two = {
      ...assembly,
      instances: [
        { ...assembly.instances[0], qty: 8 },
        { ...assembly.instances[0], id: "second" },
      ],
    };
    const { count } = readStl(encodeAssemblyStl(two));
    expect(count).toBe(8);
  });
});