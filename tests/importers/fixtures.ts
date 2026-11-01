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
/* OBJ / PLY / OFF                                                     */
/* ------------------------------------------------------------------ */

/** 四面体的 4 个唯一顶点与面索引（与 TETRA_TRIANGLES 同一几何） */
const TETRA_VERTICES: [number, number, number][] = [
  [0, 0, 0],
  [0, 10, 0],
  [10, 0, 0],
  [0, 0, 10],
];
const TETRA_FACES: [number, number, number][] = [
  [0, 1, 2],
  [0, 2, 3],
  [0, 3, 1],
  [2, 1, 3],
];

function textBytes(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

export function tetraObj(): ArrayBuffer {
  const lines = ["# kerf obj fixture", "o tetra"];
  for (const vertex of TETRA_VERTICES) lines.push(`v ${vertex[0]} ${vertex[1]} ${vertex[2]}`);
  for (const face of TETRA_FACES) lines.push(`f ${face.map((index) => index + 1).join(" ")}`);
  return textBytes(`${lines.join("\n")}\n`);
}

/** OBJ 的面引用 vt/vn 与负索引的写法，验证解析只取第一段并处理相对索引 */
export function tetraObjWithNormals(): ArrayBuffer {
  const lines = ["v 0 0 0", "v 0 10 0", "v 10 0 0", "v 0 0 10"];
  lines.push("vn 0 0 -1", "vt 0 0");
  lines.push("f 1//1 2//1 3//1");
  lines.push("f -1 -2 -3");
  return textBytes(`${lines.join("\n")}\n`);
}

export function tetraOff(): ArrayBuffer {
  const lines = ["OFF", `${TETRA_VERTICES.length} ${TETRA_FACES.length} 0`];
  for (const vertex of TETRA_VERTICES) lines.push(`${vertex[0]} ${vertex[1]} ${vertex[2]}`);
  for (const face of TETRA_FACES) lines.push(`3 ${face.join(" ")}`);
  return textBytes(`${lines.join("\n")}\n`);
}

export function tetraPlyAscii(): ArrayBuffer {
  const lines = [
    "ply",
    "format ascii 1.0",
    "comment kerf fixture",
    `element vertex ${TETRA_VERTICES.length}`,
    "property float x",
    "property float y",
    "property float z",
    `element face ${TETRA_FACES.length}`,
    "property list uchar int vertex_indices",
    "end_header",
  ];
  for (const vertex of TETRA_VERTICES) lines.push(`${vertex[0]} ${vertex[1]} ${vertex[2]}`);
  for (const face of TETRA_FACES) lines.push(`3 ${face.join(" ")}`);
  return textBytes(`${lines.join("\n")}\n`);
}

/**
 * 二进制 PLY，故意带上 trimesh 会写的额外 `property ushort stl` 面属性，
 * 用来证明跳读非几何字段是对的。
 */
export function tetraPlyBinary(): ArrayBuffer {
  const header = [
    "ply",
    "format binary_little_endian 1.0",
    `element vertex ${TETRA_VERTICES.length}`,
    "property float x",
    "property float y",
    "property float z",
    `element face ${TETRA_FACES.length}`,
    "property list uchar int vertex_indices",
    "property ushort stl",
    "end_header",
    "",
  ].join("\n");
  const headerBytes = new TextEncoder().encode(header);
  const vertexBytes = TETRA_VERTICES.length * 12;
  // 每个面：1 字节计数 + 3 × int32 索引 + 2 字节 stl 属性
  const faceBytes = TETRA_FACES.length * (1 + 12 + 2);
  const buffer = new ArrayBuffer(headerBytes.length + vertexBytes + faceBytes);
  new Uint8Array(buffer, 0, headerBytes.length).set(headerBytes);

  const view = new DataView(buffer);
  let offset = headerBytes.length;
  for (const vertex of TETRA_VERTICES) {
    for (const value of vertex) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
  }
  for (const face of TETRA_FACES) {
    view.setUint8(offset, 3);
    offset += 1;
    for (const index of face) {
      view.setInt32(offset, index, true);
      offset += 4;
    }
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return buffer;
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

/**
 * 把 gridMesh 展开成非索引三角形写成二进制 STL，用于「真的走过阈值」的导入路径。
 * 面数 = segments² × 2；510 段 → 520,200 面，刚好越过 SIMPLIFY_THRESHOLD_TRIANGLES。
 */
export function gridBinaryStl(segments: number): ArrayBuffer {
  const { positions, indices } = gridMesh(segments);
  const triangleCount = indices.length / 3;
  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const view = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(new TextEncoder().encode("kerf big STL fixture").slice(0, 80));
  view.setUint32(80, triangleCount, true);

  let offset = 84;
  for (let i = 0; i < indices.length; i += 3) {
    view.setFloat32(offset, 0, true);
    view.setFloat32(offset + 4, 0, true);
    view.setFloat32(offset + 8, 1, true);
    offset += 12;
    for (const vertex of [indices[i], indices[i + 1], indices[i + 2]]) {
      view.setFloat32(offset, positions[vertex * 3], true);
      view.setFloat32(offset + 4, positions[vertex * 3 + 1], true);
      view.setFloat32(offset + 8, positions[vertex * 3 + 2], true);
      offset += 12;
    }
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return buffer;
}

/** 10mm 立方体的 8 个角点与 12 个三角形（外法线朝外） */
const CUBE_CORNERS: [number, number, number][] = [
  [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
  [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10],
];
const CUBE_INDEXED_TRIANGLES: [number, number, number][] = [
  [0, 2, 1], [0, 3, 2],
  [4, 5, 6], [4, 6, 7],
  [0, 1, 5], [0, 5, 4],
  [3, 7, 6], [3, 6, 2],
  [0, 4, 7], [0, 7, 3],
  [1, 2, 6], [1, 6, 5],
];

/**
 * 同一个立方体重叠 repeats 份：面数越过阈值但一个面都减不掉。
 * 完全重合的副本在 meshopt 的 2% 误差内无解，用它验证「减不动不许谎报」。
 */
export function coincidentCubeMesh(repeats: number): RawMesh {
  const positions = Float32Array.from(CUBE_CORNERS.flat());
  const block: number[] = [];
  for (const triangle of CUBE_INDEXED_TRIANGLES) block.push(...triangle);
  const indices = new Uint32Array(block.length * repeats);
  for (let repeat = 0; repeat < repeats; repeat++) {
    indices.set(block, repeat * block.length);
  }
  return { positions, indices };
}
