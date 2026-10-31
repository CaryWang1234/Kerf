import type { Assembly } from "../ir/types";
import {
  ImportError,
  SIMPLIFY_THRESHOLD_TRIANGLES,
  buildAssemblyFromMesh,
  countTriangles,
  maybeSimplifyMesh,
  weldMesh,
  type RawMesh,
} from "./common";

export interface ParsedGlb {
  mesh: RawMesh;
  triangleCount: number;
  nodeCount: number;
}

const GLB_MAGIC = 0x46546c67; // "glTF"（小端）
const CHUNK_TYPE_JSON = 0x4e4f534a; // "JSON"
const CHUNK_TYPE_BIN = 0x004e4942; // "BIN\0"
const TRIANGLES_MODE = 4;
const FLOAT = 5126;
const UNSIGNED_BYTE = 5121;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const METERS_TO_MM = 1000;

const COMPONENT_BYTES: Record<number, number> = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
  sparse?: unknown;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfBuffer {
  byteLength: number;
  uri?: string;
}

interface GltfPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  mode?: number;
  extensions?: Record<string, unknown>;
}

interface GltfMesh {
  primitives: GltfPrimitive[];
}

interface GltfNode {
  children?: number[];
  mesh?: number;
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface GltfScene {
  nodes?: number[];
}

interface GltfDocument {
  asset?: { version?: string };
  scene?: number;
  scenes?: GltfScene[];
  nodes?: GltfNode[];
  meshes?: GltfMesh[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: GltfBuffer[];
  extensionsRequired?: string[];
}

/**
 * 解析 GLB（glTF 2.0 二进制）为 IR 网格。
 *
 * 单位与坐标系（CLAUDE.md §4）：
 *   - glTF 长度单位为米 → ×1000 转 mm
 *   - glTF 为 Y-up 右手系 → IR 为 Z-up：(x, y, z) → (x, −z, y)
 *   - 节点 TRS / matrix 先在世界空间烘焙，再统一做上述换算
 *
 * P0 限制：只支持 GLB 内嵌 BIN 或 base64 data URI；多节点、多 primitive
 * 烘焙后合并为单个 Part；Draco 压缩、稀疏 accessor、非三角形图元直接报错。
 */
export function parseGlb(bytes: ArrayBuffer): ParsedGlb {
  if (bytes.byteLength === 0) {
    throw new ImportError("empty_file", "GLB 文件为空");
  }
  if (bytes.byteLength < 12) {
    throw new ImportError("invalid_glb", "GLB 文件头不完整");
  }

  const header = new DataView(bytes);
  if (header.getUint32(0, true) !== GLB_MAGIC) {
    throw new ImportError("invalid_glb", "不是 GLB 文件", "文件头缺少 glTF 魔数；.gltf 文本请另存为 .glb");
  }
  const version = header.getUint32(4, true);
  if (version !== 2) {
    throw new ImportError("unsupported_glb_feature", `不支持 GLB 版本 ${version}`, "仅支持 glTF 2.0");
  }
  const declaredLength = header.getUint32(8, true);
  if (declaredLength > bytes.byteLength) {
    throw new ImportError("invalid_glb", "GLB 文件被截断", `声明 ${declaredLength} 字节，实际 ${bytes.byteLength}`);
  }

  let jsonChunk: Uint8Array | null = null;
  let binChunk: Uint8Array | null = null;
  let offset = 12;
  while (offset + 8 <= declaredLength) {
    const chunkLength = header.getUint32(offset, true);
    const chunkType = header.getUint32(offset + 4, true);
    offset += 8;
    if (offset + chunkLength > declaredLength) {
      throw new ImportError("invalid_glb", "GLB chunk 越界", `chunk 声明 ${chunkLength} 字节`);
    }
    if (chunkType === CHUNK_TYPE_JSON) {
      jsonChunk = new Uint8Array(bytes, offset, chunkLength);
    } else if (chunkType === CHUNK_TYPE_BIN) {
      binChunk = new Uint8Array(bytes, offset, chunkLength);
    }
    offset += chunkLength;
  }
  if (!jsonChunk) {
    throw new ImportError("invalid_glb", "GLB 缺少 JSON chunk");
  }

  let json: GltfDocument;
  try {
    json = JSON.parse(new TextDecoder("utf-8").decode(jsonChunk)) as GltfDocument;
  } catch {
    throw new ImportError("invalid_glb", "GLB 的 JSON chunk 解析失败");
  }
  if (!json.asset?.version?.startsWith("2")) {
    throw new ImportError("unsupported_glb_feature", "不是 glTF 2.0 资产", "仅支持 glTF 2.0");
  }
  if (json.extensionsRequired?.includes("KHR_draco_mesh_compression")) {
    throw new ImportError(
      "unsupported_glb_feature",
      "不支持 Draco 压缩的 GLB",
      "导出时关闭 Draco 压缩（mesh compression）后重试",
    );
  }

  const buffers = json.buffers ?? [];
  const bufferData = buffers.map((buffer, index) => resolveBuffer(buffer, index, binChunk));

  const accessors = json.accessors ?? [];
  const bufferViews = json.bufferViews ?? [];

  function readVec3Accessor(accessorIndex: number): Float32Array {
    const accessor = accessors[accessorIndex];
    if (!accessor) {
      throw new ImportError("invalid_glb", `accessor ${accessorIndex} 不存在`);
    }
    if (accessor.sparse) {
      throw new ImportError("unsupported_glb_feature", "不支持 sparse accessor");
    }
    if (accessor.type !== "VEC3") {
      throw new ImportError("invalid_glb", `POSITION accessor 类型应为 VEC3，实际 ${accessor.type}`);
    }
    if (accessor.componentType !== FLOAT) {
      throw new ImportError(
        "unsupported_glb_feature",
        `POSITION 仅支持 float32，实际 componentType=${accessor.componentType}`,
        "如启用了 KHR_mesh_quantization，请导出为非量化版本",
      );
    }
    const view = readAccessorView(accessor);
    const elementBytes = 3 * 4;
    const stride = view.byteStride ?? elementBytes;
    const start = view.byteOffset + (accessor.byteOffset ?? 0);
    ensureRange(view.data, start, stride, accessor.count, elementBytes, `accessor ${accessorIndex}`);

    const dataView = new DataView(view.data.buffer, view.data.byteOffset, view.data.byteLength);
    const out = new Float32Array(accessor.count * 3);
    for (let i = 0; i < accessor.count; i++) {
      out[i * 3] = dataView.getFloat32(start + i * stride, true);
      out[i * 3 + 1] = dataView.getFloat32(start + i * stride + 4, true);
      out[i * 3 + 2] = dataView.getFloat32(start + i * stride + 8, true);
    }
    return out;
  }

  function readIndexAccessor(accessorIndex: number): Uint32Array {
    const accessor = accessors[accessorIndex];
    if (!accessor) {
      throw new ImportError("invalid_glb", `索引 accessor ${accessorIndex} 不存在`);
    }
    if (accessor.sparse) {
      throw new ImportError("unsupported_glb_feature", "不支持 sparse accessor");
    }
    if (accessor.type !== "SCALAR") {
      throw new ImportError("invalid_glb", `索引 accessor 类型应为 SCALAR，实际 ${accessor.type}`);
    }
    const componentBytes = COMPONENT_BYTES[accessor.componentType];
    if (
      (accessor.componentType !== UNSIGNED_BYTE &&
        accessor.componentType !== UNSIGNED_SHORT &&
        accessor.componentType !== UNSIGNED_INT) ||
      !componentBytes
    ) {
      throw new ImportError("invalid_glb", `不支持的索引 componentType=${accessor.componentType}`);
    }
    const view = readAccessorView(accessor);
    const stride = view.byteStride ?? componentBytes;
    const start = view.byteOffset + (accessor.byteOffset ?? 0);
    ensureRange(view.data, start, stride, accessor.count, componentBytes, `索引 accessor ${accessorIndex}`);

    const dataView = new DataView(view.data.buffer, view.data.byteOffset, view.data.byteLength);
    const out = new Uint32Array(accessor.count);
    for (let i = 0; i < accessor.count; i++) {
      const at = start + i * stride;
      switch (accessor.componentType) {
        case UNSIGNED_BYTE:
          out[i] = dataView.getUint8(at);
          break;
        case UNSIGNED_SHORT:
          out[i] = dataView.getUint16(at, true);
          break;
        default:
          out[i] = dataView.getUint32(at, true);
          break;
      }
    }
    return out;
  }

  function readAccessorView(accessor: GltfAccessor): { data: Uint8Array; byteOffset: number; byteStride?: number } {
    if (accessor.bufferView === undefined) {
      throw new ImportError("invalid_glb", "accessor 缺少 bufferView");
    }
    const bufferView = bufferViews[accessor.bufferView];
    if (!bufferView) {
      throw new ImportError("invalid_glb", `bufferView ${accessor.bufferView} 不存在`);
    }
    const data = bufferData[bufferView.buffer];
    if (!data) {
      throw new ImportError("invalid_glb", `buffer ${bufferView.buffer} 不存在`);
    }
    if (bufferView.byteOffset !== undefined && bufferView.byteOffset + bufferView.byteLength > data.byteLength) {
      throw new ImportError("invalid_glb", `bufferView ${accessor.bufferView} 超出 buffer 范围`);
    }
    return {
      data,
      byteOffset: bufferView.byteOffset ?? 0,
      byteStride: bufferView.byteStride,
    };
  }

  const nodes = json.nodes ?? [];
  const meshes = json.meshes ?? [];
  const scenes = json.scenes ?? [];
  const soup: number[] = [];

  const roots = resolveRootNodes(json, nodes, scenes);
  const MAX_DEPTH = 256;

  function visitNode(nodeIndex: number, parentMatrix: number[], path: Set<number>, depth: number): void {
    if (depth > MAX_DEPTH) {
      throw new ImportError("invalid_glb", "节点层级过深", "可能存在循环引用");
    }
    if (path.has(nodeIndex)) {
      throw new ImportError("invalid_glb", `节点层级存在环：node ${nodeIndex}`);
    }
    const node = nodes[nodeIndex];
    if (!node) {
      throw new ImportError("invalid_glb", `node ${nodeIndex} 不存在`);
    }
    const world = multiplyMat4(parentMatrix, nodeLocalMatrix(node));
    const nextPath = new Set(path).add(nodeIndex);

    if (node.mesh !== undefined) {
      const mesh = meshes[node.mesh];
      if (!mesh) {
        throw new ImportError("invalid_glb", `node ${nodeIndex} 引用的 mesh ${node.mesh} 不存在`);
      }
      for (const primitive of mesh.primitives) {
        appendPrimitive(primitive, world, soup);
      }
    }

    for (const child of node.children ?? []) {
      visitNode(child, world, nextPath, depth + 1);
    }
  }

  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const root of roots) {
    visitNode(root, identity, new Set<number>(), 0);
  }

  if (soup.length === 0) {
    throw new ImportError("no_geometry", "GLB 中没有可导入的三角形", "确认场景中存在 TRIANGLES 图元");
  }

  const mesh = weldMesh(Float32Array.from(soup));
  return { mesh, triangleCount: countTriangles(mesh), nodeCount: nodes.length };

  function appendPrimitive(primitive: GltfPrimitive, world: number[], target: number[]): void {
    if (primitive.extensions && "KHR_draco_mesh_compression" in primitive.extensions) {
      throw new ImportError(
        "unsupported_glb_feature",
        "不支持 Draco 压缩的图元",
        "导出时关闭 mesh compression 后重试",
      );
    }
    const mode = primitive.mode ?? TRIANGLES_MODE;
    if (mode !== TRIANGLES_MODE) {
      throw new ImportError(
        "unsupported_glb_feature",
        `不支持的图元模式 mode=${mode}`,
        "P0 仅支持三角形（mode=4）",
      );
    }
    const positionAccessor = primitive.attributes?.POSITION;
    if (positionAccessor === undefined) {
      throw new ImportError("invalid_glb", "图元缺少 POSITION 属性");
    }
    const positions = readVec3Accessor(positionAccessor);
    const vertexCount = positions.length / 3;
    const indices = primitive.indices !== undefined ? readIndexAccessor(primitive.indices) : null;
    const indexCount = indices ? indices.length : vertexCount;
    if (indexCount % 3 !== 0) {
      throw new ImportError("invalid_glb", "索引数量不是 3 的倍数");
    }

    for (let i = 0; i < indexCount; i++) {
      const vertexIndex = indices ? indices[i] : i;
      if (vertexIndex >= vertexCount) {
        throw new ImportError("invalid_glb", `顶点索引越界：${vertexIndex} ≥ ${vertexCount}`);
      }
      const [x, y, z] = transformPoint(
        world,
        positions[vertexIndex * 3],
        positions[vertexIndex * 3 + 1],
        positions[vertexIndex * 3 + 2],
      );
      // 米 → mm；Y-up → Z-up
      target.push(x * METERS_TO_MM, -z * METERS_TO_MM, y * METERS_TO_MM);
    }
  }
}

export async function importGlb(bytes: ArrayBuffer, fileName: string): Promise<Assembly> {
  const parsed = parseGlb(bytes);
  const prepared = await maybeSimplifyMesh(parsed.mesh);
  if (prepared.simplified) {
    console.warn(
      `[kerf:glb] ${fileName} 三角形超过 ${SIMPLIFY_THRESHOLD_TRIANGLES}，` +
        `已减面：${prepared.originalTriangleCount} → ${countTriangles(prepared.mesh)}`,
    );
  }
  return buildAssemblyFromMesh({ fileName, format: "glb", mesh: prepared.mesh });
}

/* ------------------------------------------------------------------ */
/* 内部工具                                                            */
/* ------------------------------------------------------------------ */

function resolveBuffer(buffer: GltfBuffer, index: number, binChunk: Uint8Array | null): Uint8Array {
  if (buffer.uri) {
    return decodeDataUri(buffer.uri);
  }
  if (index !== 0) {
    throw new ImportError("invalid_glb", `buffer ${index} 缺少 uri`);
  }
  if (!binChunk) {
    throw new ImportError("invalid_glb", "GLB 缺少 BIN chunk");
  }
  if (binChunk.byteLength < buffer.byteLength) {
    throw new ImportError("invalid_glb", "BIN chunk 小于声明的 buffer 大小");
  }
  return binChunk;
}

function decodeDataUri(uri: string): Uint8Array {
  if (!uri.startsWith("data:")) {
    throw new ImportError(
      "unsupported_glb_feature",
      "不支持外部 .bin 引用",
      "请用内嵌 BIN 的 .glb 重新导出",
    );
  }
  const comma = uri.indexOf(",");
  if (comma < 0 || !uri.slice(5, comma).endsWith(";base64")) {
    throw new ImportError("unsupported_glb_feature", "仅支持 base64 data URI");
  }
  const binary = atob(uri.slice(comma + 1));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function ensureRange(
  data: Uint8Array,
  start: number,
  stride: number,
  count: number,
  elementBytes: number,
  label: string,
): void {
  if (count > 0 && start + stride * (count - 1) + elementBytes > data.byteLength) {
    throw new ImportError("invalid_glb", `${label} 超出 buffer 范围`);
  }
}

function resolveRootNodes(json: GltfDocument, nodes: GltfNode[], scenes: GltfScene[]): number[] {
  if (scenes.length > 0) {
    const scene = scenes[json.scene ?? 0];
    if (!scene) {
      throw new ImportError("invalid_glb", `scene 索引 ${json.scene ?? 0} 越界`);
    }
    return scene.nodes ?? [];
  }
  const childIndices = new Set<number>();
  for (const node of nodes) {
    for (const child of node.children ?? []) childIndices.add(child);
  }
  return nodes.map((_, index) => index).filter((index) => !childIndices.has(index));
}

function nodeLocalMatrix(node: GltfNode): number[] {
  if (node.matrix) {
    if (node.matrix.length !== 16) {
      throw new ImportError("invalid_glb", "节点 matrix 长度不是 16");
    }
    return node.matrix.slice();
  }
  const [tx = 0, ty = 0, tz = 0] = node.translation ?? [];
  const [qx = 0, qy = 0, qz = 0, qw = 1] = node.rotation ?? [];
  const [sx = 1, sy = 1, sz = 1] = node.scale ?? [];

  // 四元数 → 旋转矩阵，列主序；乘积中的 2× 已折进 xx/xy/... 变量
  const x2 = qx + qx;
  const y2 = qy + qy;
  const z2 = qz + qz;
  const xx = qx * x2;
  const xy = qx * y2;
  const xz = qx * z2;
  const yy = qy * y2;
  const yz = qy * z2;
  const zz = qz * z2;
  const wx = qw * x2;
  const wy = qw * y2;
  const wz = qw * z2;

  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function multiplyMat4(parent: number[], local: number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += parent[k * 4 + row] * local[column * 4 + k];
      }
      out[column * 4 + row] = sum;
    }
  }
  return out;
}

function transformPoint(matrix: number[], x: number, y: number, z: number): [number, number, number] {
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}
