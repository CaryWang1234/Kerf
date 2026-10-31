import { describe, expect, it } from "vitest";
import { importStl } from "../../lib/importers/stl";
import { assemblyToWire } from "../../lib/plate/client";
import { tetraBinaryStl } from "../importers/fixtures";

describe("assemblyToWire", () => {
  it("把 typed array 转成 JSON 数组并保留实例", async () => {
    const assembly = await importStl(tetraBinaryStl(), "tetra.stl");
    const wire = assemblyToWire(assembly);

    expect(wire.units).toBe("mm");
    expect(wire.parts).toHaveLength(1);
    expect(Array.isArray(wire.parts[0].canonicalMesh.positions)).toBe(true);
    expect(wire.parts[0].canonicalMesh.positions).toHaveLength(12);
    expect(wire.parts[0].canonicalMesh.indices).toHaveLength(12);
    expect(wire.instances[0].transform).toHaveLength(16);
    expect(JSON.parse(JSON.stringify(wire)).parts[0].canonicalMesh.indices).toEqual([
      0, 1, 2, 0, 2, 3, 0, 3, 1, 2, 1, 3,
    ]);
  });
});
