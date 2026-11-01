import { describe, expect, it } from "vitest";
import {
  SIMPLIFY_THRESHOLD_TRIANGLES,
  maybeSimplifyMesh,
} from "../../lib/importers/common";
import { importStl } from "../../lib/importers/stl";
import { coincidentCubeMesh, gridBinaryStl, gridMesh } from "./fixtures";

/** 越过阈值用的段数：510² × 2 = 520,200 面 */
const SEGMENTS = Math.ceil(Math.sqrt(SIMPLIFY_THRESHOLD_TRIANGLES / 2)) + 10;
const BIG_STL_TRIANGLES = SEGMENTS * SEGMENTS * 2;
const bigStlBytes = gridBinaryStl(SEGMENTS);

it(
  "超过 50 万三角形时自动减面到 20%",
  async () => {
    const mesh = gridMesh(600); // 720,000 三角形
    const originalTriangles = mesh.indices.length / 3;
    expect(originalTriangles).toBeGreaterThan(SIMPLIFY_THRESHOLD_TRIANGLES);

    const result = await maybeSimplifyMesh(mesh);
    const simplifiedTriangles = result.mesh.indices.length / 3;
    console.log(`[large] ${originalTriangles} → ${simplifiedTriangles}`);

    expect(result.simplified).toBe(true);
    expect(simplifiedTriangles).toBeLessThanOrEqual(Math.ceil(originalTriangles * 0.2 * 1.05));
  },
  60_000,
);

describe("importStl 的减面开关", () => {
  it(
    "默认减面并把前后面数写进 lineage",
    async () => {
      const assembly = await importStl(bigStlBytes, "big.stl");
      const part = assembly.parts[0];
      expect(part.canonicalMesh.triangleCount).toBeLessThanOrEqual(
        Math.ceil(BIG_STL_TRIANGLES * 0.2 * 1.05),
      );
      expect(part.canonicalMesh.triangleCount).toBeGreaterThan(0);
      expect(part.provenance.lineage.at(-1)).toBe(
        `simplify:${BIG_STL_TRIANGLES}:${part.canonicalMesh.triangleCount}`,
      );
    },
    120_000,
  );

  it(
    "simplify:false 保留原始面数，也不写减面记录",
    async () => {
      const assembly = await importStl(bigStlBytes, "big.stl", { simplify: false });
      const part = assembly.parts[0];
      expect(part.canonicalMesh.triangleCount).toBe(BIG_STL_TRIANGLES);
      expect(
        part.provenance.lineage.some((entry) => entry.startsWith("simplify:")),
      ).toBe(false);
    },
    120_000,
  );
});

it(
  "减不动时不许报成已减面（完全重合的副本网格）",
  async () => {
    // 43,350 份同一个 10mm 立方 = 520,200 面，越过阈值但 meshopt 一个面都去不掉。
    // 以前这里会返回 simplified:true，界面于是显示「自动减面 520,200 → 520,200」的假账。
    const mesh = coincidentCubeMesh(43_350);
    expect(mesh.indices.length / 3).toBeGreaterThan(SIMPLIFY_THRESHOLD_TRIANGLES);

    const result = await maybeSimplifyMesh(mesh);
    expect(result.simplified).toBe(false);
    expect(result.mesh).toBe(mesh);
  },
  120_000,
);
