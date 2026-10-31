import type { Assembly } from "@/lib/ir/types";
import { SIDECAR_BASE_URL } from "@/lib/sidecar/client";
import type { AssemblyWire, PlateResult, SliceResult } from "./types";

export function assemblyToWire(assembly: Assembly): AssemblyWire {
  return {
    id: assembly.id,
    name: assembly.name,
    units: "mm",
    up: "Z",
    parts: assembly.parts.map((part) => ({
      id: part.id,
      name: part.name,
      material: { id: part.material.id },
      canonicalMesh: {
        positions: Array.from(part.canonicalMesh.positions),
        indices: Array.from(part.canonicalMesh.indices),
      },
    })),
    instances: assembly.instances.map((instance) => ({
      id: instance.id,
      partId: instance.partId,
      transform: [...instance.transform],
      qty: instance.qty,
    })),
  };
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${SIDECAR_BASE_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`sidecar HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export function requestPlate(assembly: Assembly, bedMm?: number): Promise<PlateResult> {
  return post<PlateResult>("/api/plate", { assembly: assemblyToWire(assembly), bedMm });
}

export function requestSlice(
  assembly: Assembly,
  partName: string,
  bedMm?: number,
): Promise<SliceResult> {
  return post<SliceResult>("/api/slice", {
    assembly: assemblyToWire(assembly),
    partName,
    bedMm,
  });
}
