import type { Assembly, BoundsMm, Part } from "@/lib/ir/types";
import { AssemblySchema } from "@/lib/ir/types";
import type {
  WorkbenchBom,
  WorkbenchJob,
  WorkbenchOrigin,
  WorkbenchScad,
} from "@/lib/workbench/types";

export const PROJECT_SCHEMA = 1;

const CHUNK = 0x8000;

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    out += btoa(String.fromCharCode(...bytes.subarray(offset, offset + CHUNK)));
  }
  return out;
}

function base64ToBytes(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function encodeTypedArray(view: Float32Array | Uint32Array): string {
  return bytesToBase64(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
}

function decodeTypedArray<T extends Float32Array | Uint32Array>(
  text: string,
  make: new (buffer: ArrayBuffer) => T,
  label: string,
): T {
  const bytes = base64ToBytes(text);
  if (bytes.byteLength % 4 !== 0) {
    throw new Error(`项目网格的 ${label} 字节数不是 4 的倍数`);
  }
  // 两侧都是小端 x86/ARM，项目文件不跨大端机器使用
  return new make(bytes.buffer as ArrayBuffer);
}

export interface SerializedMesh {
  format: "tri-mesh-v1-b64";
  positions: string;
  indices: string;
  triangleCount: number;
  boundsMm: BoundsMm;
}

export type SerializedPart = Omit<Part, "canonicalMesh"> & { canonicalMesh: SerializedMesh };
export type SerializedAssembly = Omit<Assembly, "parts"> & { parts: SerializedPart[] };

export function encodeAssembly(assembly: Assembly): SerializedAssembly {
  return {
    ...assembly,
    parts: assembly.parts.map((part) => ({
      ...part,
      canonicalMesh: {
        format: "tri-mesh-v1-b64",
        positions: encodeTypedArray(part.canonicalMesh.positions),
        indices: encodeTypedArray(part.canonicalMesh.indices),
        triangleCount: part.canonicalMesh.triangleCount,
        boundsMm: part.canonicalMesh.boundsMm,
      },
    })),
  };
}

export function decodeAssembly(serialized: SerializedAssembly): Assembly {
  const parts = serialized.parts.map((part) => {
    const indices = decodeTypedArray(part.canonicalMesh.indices, Uint32Array, "indices");
    if (part.canonicalMesh.triangleCount * 3 !== indices.length) {
      throw new Error(`项目网格面数对不上：${part.name}`);
    }
    return {
      ...part,
      canonicalMesh: {
        format: "tri-mesh-v1" as const,
        positions: decodeTypedArray(part.canonicalMesh.positions, Float32Array, "positions"),
        indices,
        triangleCount: part.canonicalMesh.triangleCount,
        boundsMm: part.canonicalMesh.boundsMm,
      },
    };
  });
  return AssemblySchema.parse({ ...serialized, parts });
}

export interface ProjectData {
  assembly: SerializedAssembly | null;
  origin: WorkbenchOrigin | null;
  scad: WorkbenchScad | null;
  bom: WorkbenchBom | null;
  job: WorkbenchJob | null;
}

export interface ProjectRecord {
  schema: number;
  id: string;
  name: string;
  origin: WorkbenchOrigin | null;
  updatedAt: string;
  data: ProjectData;
}

export interface ProjectEntry {
  id: string;
  name: string;
  origin: WorkbenchOrigin | null;
  updatedAt: string;
  hasAssembly: boolean;
  hasScad: boolean;
}

export interface ProjectSource {
  assembly: Assembly | null;
  origin: WorkbenchOrigin | null;
  scad: WorkbenchScad | null;
  bom: WorkbenchBom | null;
  job: WorkbenchJob | null;
}

export function encodeProjectData(source: ProjectSource): ProjectData {
  return {
    assembly: source.assembly ? encodeAssembly(source.assembly) : null,
    origin: source.origin,
    scad: source.scad,
    bom: source.bom,
    job: source.job,
  };
}

export function decodeProjectData(data: ProjectData): ProjectSource {
  return {
    assembly: data.assembly ? decodeAssembly(data.assembly) : null,
    origin: data.origin ?? null,
    scad: data.scad ?? null,
    bom: data.bom ?? null,
    job: data.job ?? null,
  };
}

export function decodeProjectRecord(record: ProjectRecord): ProjectSource {
  if (record.schema !== PROJECT_SCHEMA) {
    throw new Error(`不认识的项目版本 ${record.schema}`);
  }
  return decodeProjectData(record.data);
}
