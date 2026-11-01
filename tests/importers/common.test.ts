import { describe, expect, it } from "vitest";
import {
  computeBoundsMm,
  computeVolumeCm3,
  maybeSimplifyMesh,
  simplifyMesh,
  weldMesh,
} from "../../lib/importers/common";
import { TETRA_TRIANGLES, gridMesh } from "./fixtures";

function tetraSoup(): Float32Array {
  const values: number[] = [];
  for (const triangle of TETRA_TRIANGLES) {
    values.push(...triangle.a, ...triangle.b, ...triangle.c);
  }
  return Float32Array.from(values);
}

describe("weldMesh", () => {
  it("合并共享顶点并保持三角形数量", () => {
    const mesh = weldMesh(tetraSoup());
    expect(mesh.positions).toHaveLength(4 * 3);
    expect(mesh.indices).toHaveLength(12);
  });

  it("包围盒为 10×10×10 mm", () => {
    const mesh = weldMesh(tetraSoup());
    expect(computeBoundsMm(mesh)).toEqual({ minMm: [0, 0, 0], maxMm: [10, 10, 10] });
  });

  it("体积为 1000/6 mm³", () => {
    const mesh = weldMesh(tetraSoup());
    expect(computeVolumeCm3(mesh)).toBeCloseTo(1000 / 6 / 1000, 5);
  });
});

describe("maybeSimplifyMesh", () => {
  it("未超过阈值时原样返回", async () => {
    const mesh = gridMesh(10); // 200 三角形
    const result = await maybeSimplifyMesh(mesh);
    expect(result.simplified).toBe(false);
    expect(result.mesh).toBe(mesh);
    expect(result.originalTriangleCount).toBe(200);
  });

  it("simplify:false 时即使超阈值也原样返回", async () => {
    const mesh = gridMesh(10);
    const result = await maybeSimplifyMesh(mesh, { simplify: false, thresholdTriangles: 10 });
    expect(result.simplified).toBe(false);
    expect(result.mesh).toBe(mesh);
    expect(result.originalTriangleCount).toBe(200);
  });

  it("超过阈值时减面且索引仍然有效", async () => {
    const mesh = gridMesh(10);
    const result = await maybeSimplifyMesh(mesh, { thresholdTriangles: 10 });

    expect(result.simplified).toBe(true);
    expect(result.originalTriangleCount).toBe(200);
    expect(result.mesh.indices.length).toBeLessThan(mesh.indices.length);
    expect(result.mesh.indices.length % 3).toBe(0);

    const vertexCount = result.mesh.positions.length / 3;
    expect(vertexCount).toBeGreaterThan(0);
    for (const index of result.mesh.indices) {
      expect(index).toBeLessThan(vertexCount);
    }
    // 平面网格减面后仍在 z=0
    for (let i = 2; i < result.mesh.positions.length; i += 3) {
      expect(result.mesh.positions[i]).toBeCloseTo(0, 4);
    }
  });

  it("simplifyMesh 目标为 20% 索引数", async () => {
    const mesh = gridMesh(10); // 600 索引
    const simplified = await simplifyMesh(mesh, 0.2);
    expect(simplified.indices.length).toBeLessThanOrEqual(120);
    expect(simplified.indices.length).toBeGreaterThan(0);
  });
});
