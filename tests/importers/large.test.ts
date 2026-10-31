import { expect, it } from "vitest";
import { SIMPLIFY_THRESHOLD_TRIANGLES, maybeSimplifyMesh } from "../../lib/importers/common";
import { gridMesh } from "./fixtures";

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
