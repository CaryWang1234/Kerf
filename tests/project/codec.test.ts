import { describe, expect, it } from "vitest";
import {
  buildAssemblyFromMesh,
  seatPartOnBed,
  scaleAssemblyPart,
} from "@/lib/importers/common";
import type { Assembly } from "@/lib/ir/types";
import {
  PROJECT_SCHEMA,
  decodeProjectData,
  decodeProjectRecord,
  encodeProjectData,
  type ProjectSource,
} from "@/lib/project/codec";

function cubeMesh(offsetZ = 0) {
  const positions = new Float32Array([
    0, 0, offsetZ, 10, 0, offsetZ, 0, 10, offsetZ,
    0, 0, offsetZ + 10, 0, 10, offsetZ + 10, 10, 0, offsetZ + 10,
  ]);
  return { positions, indices: new Uint32Array([0, 1, 2, 3, 4, 5]) };
}

function assemblyWithMesh(): Assembly {
  return buildAssemblyFromMesh({
    fileName: "bracket.stl",
    format: "stl",
    mesh: cubeMesh(2.5),
  });
}

function source(assembly: Assembly | null): ProjectSource {
  return { assembly, origin: assembly ? "import" : null, scad: null, bom: null, job: null };
}

describe("项目编解码", () => {
  it("网格按位往返，Float32 精度不丢", () => {
    const assembly = assemblyWithMesh();
    const decoded = decodeProjectData(encodeProjectData(source(assembly)));

    expect(decoded.assembly).not.toBeNull();
    const before = assembly.parts[0].canonicalMesh;
    const after = decoded.assembly!.parts[0].canonicalMesh;
    expect([...after.positions]).toEqual([...before.positions]);
    expect([...after.indices]).toEqual([...before.indices]);
    expect(after.triangleCount).toBe(before.triangleCount);
    expect(after.boundsMm).toEqual(before.boundsMm);
    expect(after.format).toBe("tri-mesh-v1");
  });

  it("缩放与垫底的 lineage 原样带回来", () => {
    const base = assemblyWithMesh();
    const partId = base.parts[0].id;
    const edited = seatPartOnBed(scaleAssemblyPart(base, partId, 1.5), partId);

    const decoded = decodeProjectData(encodeProjectData(source(edited)));
    const part = decoded.assembly!.parts[0];
    expect(part.provenance.lineage).toEqual(edited.parts[0].provenance.lineage);
    expect(part.provenance.lineage.some((tag) => tag.startsWith("scale:"))).toBe(true);
    expect(part.provenance.lineage.some((tag) => tag.startsWith("seat:"))).toBe(true);
    expect(part.canonicalMesh.boundsMm.minMm[2]).toBeCloseTo(0, 5);
    expect(part.volumeCm3).toBeCloseTo(edited.parts[0].volumeCm3, 4);
  });

  it("装配元数据里的 Date 经过 JSON 后仍是 Date", () => {
    const assembly = assemblyWithMesh();
    const json = JSON.parse(JSON.stringify(encodeProjectData(source(assembly))));
    const decoded = decodeProjectData(json);
    expect(decoded.assembly!.metadata.createdAt).toBeInstanceOf(Date);
  });

  it("scad / bom / job 一起往返", () => {
    const assembly = assemblyWithMesh();
    const payload = encodeProjectData({
      assembly,
      origin: "model",
      scad: { modelName: "holder.scad", source: "cube([1,1,1]);", values: { wall: 2 } },
      bom: {
        title: "holder",
        rows: [{ no: 1, name: "holder", kind: "print", qty: 2 }],
        images: ["data:image/png;base64,AA=="],
      },
      job: {
        fingerprint: "f",
        plate: { ok: true, bedMm: 220, spacingMm: 3, items: [], count: 2, totalTriangles: 4 },
        slice: null,
        updatedAt: 123,
      },
    });

    const decoded = decodeProjectData(payload);
    expect(decoded.scad).toEqual({ modelName: "holder.scad", source: "cube([1,1,1]);", values: { wall: 2 } });
    expect(decoded.bom?.rows[0].qty).toBe(2);
    expect(decoded.job?.plate?.ok ? decoded.job.plate.count : -1).toBe(2);
    expect(decoded.origin).toBe("model");
  });

  it("空项目也能往返", () => {
    const decoded = decodeProjectData(encodeProjectData(source(null)));
    expect(decoded.assembly).toBeNull();
    expect(decoded.origin).toBeNull();
    expect(decoded.job).toBeNull();
  });

  it("面数与索引对不上时拒绝加载", () => {
    const assembly = assemblyWithMesh();
    const broken = encodeProjectData(source(assembly));
    broken.assembly!.parts[0].canonicalMesh.triangleCount = 99;
    expect(() => decodeProjectData(broken)).toThrow(/面数/);
  });

  it("不认识的项目版本直接报错", () => {
    expect(() =>
      decodeProjectRecord({
        schema: PROJECT_SCHEMA + 1,
        id: "x",
        name: "x",
        origin: null,
        updatedAt: "2026-01-01T00:00:00Z",
        data: encodeProjectData(source(null)),
      }),
    ).toThrow(/版本/);
  });
});
