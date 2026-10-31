/**
 * 测试用最小二进制 fixture 构造器。
 * 全部在内存中生成字节，避免往仓库提交不可 diff 的二进制文件。
 */
import type { RawMesh } from "../../lib/importers/common";

export type Triangle = {
  a: [number, number, number];
  b: [number, number, number];
  c: [number, number, number];
};

/** 10mm 四面体：4 个三角形，体积 1000/6 mm³，包围盒 10×10×10 */
export const TETRA_TRIANGLES: Triangle[] = [
  { a: [0, 0, 0], b: [0, 10, 0], c: [10, 0, 0] }, // z=0 面，朝 -Z
  { a: [0, 0, 0], b: [10, 0, 0], c: [0, 0, 10] }, // y=0 面，朝 -Y
  { a: [0, 0, 0], b: [0, 0, 10], c: [0, 10, 0] }, // x=0 面，朝 -X
  { a: [10, 0, 0], b: [0, 10, 0], c: [0, 0, 10] }, // 斜面，朝 +X+Y+Z
];

function facetNormal(triangle: Triangle): [number, number, number] {
  const ux = triangle.b[0] - triangle.a[0];
  const uy = triangle.b[1] - triangle.a[1];
  const uz = triangle.b[2] - triangle.a[2];
  const vx = triangle.c[0] - triangle.a[0];
  const vy = triangle.c[1] - triangle.a[1];
  const vz = triangle.c[2] - triangle.a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz) || 1;
  return [nx / length, ny / length, nz / length];
}

export function binaryStl(triangles: Triangle[], header = "Kerf P0 binary STL fixture"): ArrayBuffer {
  const buffer = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buffer);
  const headerBytes = new TextEncoder().encode(header).slice(0, 80);
  new Uint8Array(buffer, 0, headerBytes.length).set(headerBytes);
  view.setUint32(80, triangles.length, true);

  let offset = 84;
  for (const triangle of triangles) {
    const normal = facetNormal(triangle);
    for (const value of normal) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
    for (const vertex of [triangle.a, triangle.b, triangle.c]) {
      for (const value of vertex) {
        view.setFloat32(offset, value, true);
        offset += 4;
      }
    }
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return buffer;
}

export function tetraBinaryStl(): ArrayBuffer {
  return binaryStl(TETRA_TRIANGLES);
}

export function tetraAsciiStl(): ArrayBuffer {
  const lines = ["solid kerf-tetra"];
  for (const triangle of TETRA_TRIANGLES) {
    const normal = facetNormal(triangle);
    lines.push(`  facet normal ${normal[0]} ${normal[1]} ${normal[2]}`);
    lines.push("    outer loop");
    for (const vertex of [triangle.a, triangle.b, triangle.c]) {
      lines.push(`      vertex ${vertex[0]} ${vertex[1]} ${vertex[2]}`);
    }
    lines.push("    endloop");
    lines.push("  endfacet");
  }
  lines.push("endsolid kerf-tetra");
  return new TextEncoder().encode(lines.join("\n")).buffer as ArrayBuffer;
}

/* ------------------------------------------------------------------ */
/* GLB                                                                 */
/* ------------------------------------------------------------------ */

function padTo4(bytes: Uint8Array, fill: number): Uint8Array {
  const padding = (4 - (bytes.length % 4)) % 4;
  if (padding === 0) return bytes;
  const padded = new Uint8Array(bytes.length + padding);
  padded.set(bytes);
  padded.fill(fill, bytes.length);
  return padded;
}

export function buildGlbFile(json: unknown, binaryChunk?: Uint8Array): ArrayBuffer {
  const jsonBytes = padTo4(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const binBytes = binaryChunk ? padTo4(binaryChunk, 0) : null;
  const totalBytes = 12 + 8 + jsonBytes.length + (binBytes ? 8 + binBytes.length : 0);

  const out = new ArrayBuffer(totalBytes);
  const view = new DataView(out);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalBytes, true);

  let offset = 12;
  view.setUint32(offset, jsonBytes.length, true);
  view.setUint32(offset + 4, 0x4e4f534a, true);
  offset += 8;
  new Uint8Array(out, offset, jsonBytes.length).set(jsonBytes);
  offset += jsonBytes.length;

  if (binBytes) {
    view.setUint32(offset, binBytes.length, true);
    view.setUint32(offset + 4, 0x004e4942, true);
    offset += 8;
    new Uint8Array(out, offset, binBytes.length).set(binBytes);
  }
  return out;
}

function float32Bytes(values: number[]): Uint8Array {
  const buffer = new ArrayBuffer(values.length * 4);
  const view = new DataView(buffer);
  values.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return new Uint8Array(buffer);
}

export interface TriangleGlbOptions {
  /** glTF 单位：米 */
  positionsM?: number[][];
  /** 父节点平移，米 */
  parentTranslationM?: [number, number, number];
  /** 子节点缩放 */
  childScale?: [number, number, number];
  /** 覆盖 buffers[0].uri，用于测试外部 .bin 拒绝逻辑 */
  bufferUri?: string;
}

/**
 * 两级节点 + 无索引单三角形：
 *   父节点 translation → 子节点 scale → mesh
 * 用于同时验证层级矩阵、米→mm、Y-up→Z-up。
 */
export function triangleGlb(options: TriangleGlbOptions = {}): ArrayBuffer {
  const positionsM = options.positionsM ?? [
    [0, 0, 0],
    [0.01, 0, 0],
    [0, 0.02, 0.03],
  ];
  const bin = float32Bytes(positionsM.flat());

  const json = {
    asset: { version: "2.0", generator: "kerf-p0-fixture" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { children: [1], translation: options.parentTranslationM ?? [0.005, 0, 0] },
      { mesh: 0, scale: options.childScale ?? [2, 2, 2] },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 4 }] }],
    accessors: [
      {
        bufferView: 0,
        byteOffset: 0,
        componentType: 5126,
        count: positionsM.length,
        type: "VEC3",
      },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.byteLength }],
    buffers: [{ byteLength: bin.byteLength, ...(options.bufferUri ? { uri: options.bufferUri } : {}) }],
  };
  return buildGlbFile(json, bin);
}

/* ------------------------------------------------------------------ */
/* 网格                                                                */
/* ------------------------------------------------------------------ */

/** 平面网格，用于减面测试 */
export function gridMesh(segments = 10): RawMesh {
  const vertexCount = (segments + 1) * (segments + 1);
  const positions = new Float32Array(vertexCount * 3);
  for (let row = 0; row <= segments; row++) {
    for (let column = 0; column <= segments; column++) {
      const index = row * (segments + 1) + column;
      positions[index * 3] = column * 10;
      positions[index * 3 + 1] = row * 10;
      positions[index * 3 + 2] = 0;
    }
  }
  const indices = new Uint32Array(segments * segments * 6);
  let write = 0;
  for (let row = 0; row < segments; row++) {
    for (let column = 0; column < segments; column++) {
      const topLeft = row * (segments + 1) + column;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + segments + 1;
      const bottomRight = bottomLeft + 1;
      indices[write++] = topLeft;
      indices[write++] = bottomLeft;
      indices[write++] = topRight;
      indices[write++] = topRight;
      indices[write++] = bottomLeft;
      indices[write++] = bottomRight;
    }
  }
  return { positions, indices };
}
