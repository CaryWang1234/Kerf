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

export interface ParsedPly {
  mesh: RawMesh;
  triangleCount: number;
  vertexCount: number;
  encoding: "ascii" | "binary_little_endian" | "binary_big_endian";
}

type ScalarType =
  | "char" | "int8" | "uchar" | "uint8"
  | "short" | "int16" | "ushort" | "uint16"
  | "int" | "int32" | "uint" | "uint32"
  | "float" | "float32" | "double" | "float64";

interface Property {
  name: string;
  type: ScalarType;
  /** list 属性的计数类型与元素类型；非 list 为 null */
  list: { countType: ScalarType; itemType: ScalarType } | null;
}

interface Element {
  name: string;
  count: number;
  properties: Property[];
}

const BYTE_WIDTH: Record<ScalarType, number> = {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8,
};

/**
 * PLY 只取 x/y/z 与面索引；颜色、法线、自定义属性按字节宽度跳读。
 * DECISION: 单位按 mm 原样导入（与 STL/OBJ 一致，CLAUDE.md §4）。
 */
export function parsePly(bytes: ArrayBuffer, fileName: string): ParsedPly {
  const { header, bodyOffset } = readHeader(bytes);
  const vertices = header.elements.find((element) => element.name === "vertex");
  const faces = header.elements.find((element) => element.name === "face");
  if (!vertices || vertices.count === 0) {
    throw new ImportError("invalid_ply", "PLY 中没有顶点", `确认文件包含 element vertex：${fileName}`);
  }
  if (!faces || faces.count === 0) {
    throw new ImportError("invalid_ply", "PLY 中没有面", "只有顶点（点云）无法生成可打印网格");
  }

  const littleEndian = header.format !== "binary_big_endian";
  const positions =
    header.format === "ascii"
      ? readAsciiMesh(bytes, bodyOffset, vertices, faces)
      : readBinaryMesh(bytes, bodyOffset, vertices, faces, littleEndian);
  const mesh = weldMesh(positions.positions, positions.indices);
  return {
    mesh,
    triangleCount: countTriangles(mesh),
    vertexCount: vertices.count,
    encoding: header.format,
  };
}

export async function importPly(bytes: ArrayBuffer, fileName: string): Promise<Assembly> {
  const parsed = parsePly(bytes, fileName);
  const prepared = await maybeSimplifyMesh(parsed.mesh);
  if (prepared.simplified) {
    console.warn(
      `[kerf:ply] ${fileName} 三角形超过 ${SIMPLIFY_THRESHOLD_TRIANGLES}，` +
        `已减面：${prepared.originalTriangleCount} → ${countTriangles(prepared.mesh)}`,
    );
  }
  return buildAssemblyFromMesh({ fileName, format: "ply", mesh: prepared.mesh });
}

/* ------------------------------------------------------------------ */
/* 头部                                                                */
/* ------------------------------------------------------------------ */

interface PlyHeader {
  format: "ascii" | "binary_little_endian" | "binary_big_endian";
  elements: Element[];
}

function readHeader(bytes: ArrayBuffer): { header: PlyHeader; bodyOffset: number } {
  const decoder = new TextDecoder("ascii", { fatal: false });
  const head = decoder.decode(bytes.slice(0, Math.min(bytes.byteLength, 65_536)));
  const endPosition = head.indexOf("end_header");
  if (!head.startsWith("ply")) {
    throw new ImportError("invalid_ply", "不是 PLY 文件", "文件头缺少 ply 魔数");
  }
  if (endPosition < 0) {
    throw new ImportError("invalid_ply", "PLY 头部不完整", "找不到 end_header，文件可能被截断");
  }
  const headerText = head.slice(0, endPosition);
  const lineEnd = head.indexOf("\n", endPosition);
  if (lineEnd < 0) {
    throw new ImportError("invalid_ply", "PLY 头部不完整", "end_header 后缺少换行");
  }

  let format: PlyHeader["format"] | null = null;
  const elements: Element[] = [];
  for (const rawLine of headerText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line === "ply" || line.startsWith("comment") || line.startsWith("obj_info")) continue;
    const [keyword, ...rest] = line.split(/\s+/);
    if (keyword === "format") {
      const value = rest[0];
      if (value !== "ascii" && value !== "binary_little_endian" && value !== "binary_big_endian") {
        throw new ImportError("invalid_ply", `PLY 编码无法处理：${value ?? "缺失"}`, "仅支持 ascii 与 binary");
      }
      format = value;
      continue;
    }
    if (keyword === "element") {
      const count = Number.parseInt(rest[1], 10);
      if (!Number.isFinite(count) || count < 0) {
        throw new ImportError("invalid_ply", `PLY 元素数量非法：${rest[1]}`);
      }
      elements.push({ name: rest[0], count, properties: [] });
      continue;
    }
    if (keyword === "property") {
      const current = elements[elements.length - 1];
      if (!current) {
        throw new ImportError("invalid_ply", "PLY 属性出现在元素声明之前");
      }
      if (rest[0] === "list") {
        current.properties.push({
          name: rest[3] ?? "",
          type: rest[2] as ScalarType,
          list: { countType: rest[1] as ScalarType, itemType: rest[2] as ScalarType },
        });
      } else {
        current.properties.push({ name: rest[1] ?? "", type: rest[0] as ScalarType, list: null });
      }
    }
  }
  if (!format) throw new ImportError("invalid_ply", "PLY 头部缺少 format 声明");
  for (const element of elements) {
    for (const property of element.properties) {
      const type = property.list?.itemType ?? property.type;
      if (BYTE_WIDTH[type] === undefined) {
        throw new ImportError("invalid_ply", `PLY 属性类型无法处理：${type}`, `属性 ${property.name}`);
      }
    }
  }
  // bodyOffset 用字节而非字符偏移：头部是纯 ASCII，两者相等
  return { header: { format, elements }, bodyOffset: lineEnd + 1 };
}

/* ------------------------------------------------------------------ */
/* ASCII                                                               */
/* ------------------------------------------------------------------ */

function readAsciiMesh(
  bytes: ArrayBuffer,
  bodyOffset: number,
  vertices: Element,
  faces: Element,
): { positions: Float32Array; indices: Uint32Array } {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(bodyOffset));
  const tokens = text.split(/\s+/).filter(Boolean);
  const xIndex = vertexComponent(vertices, "x");
  const yIndex = vertexComponent(vertices, "y");
  const zIndex = vertexComponent(vertices, "z");
  const stride = vertices.properties.length;
  const indices: number[] = [];
  const positions = new Float32Array(vertices.count * 3);

  let cursor = 0;
  for (let vertex = 0; vertex < vertices.count; vertex++) {
    const base = cursor;
    if (base + stride > tokens.length) {
      throw new ImportError("invalid_ply", "PLY 顶点数据被截断", `第 ${vertex + 1} 个顶点缺少字段`);
    }
    positions[vertex * 3] = asciiNumber(tokens[base + xIndex], "x");
    positions[vertex * 3 + 1] = asciiNumber(tokens[base + yIndex], "y");
    positions[vertex * 3 + 2] = asciiNumber(tokens[base + zIndex], "z");
    cursor += stride;
  }

  const indexProperty = faces.properties.find((property) => property.list) ?? null;
  if (!indexProperty?.list) {
    throw new ImportError("invalid_ply", "PLY 面缺少 vertex_indices 列表属性");
  }
  for (let face = 0; face < faces.count; face++) {
    const count = Number.parseInt(tokens[cursor], 10);
    if (!Number.isFinite(count) || count < 3) {
      throw new ImportError("invalid_ply", "PLY 面记录非法", `第 ${face + 1} 个面的顶点数不足 3`);
    }
    const ring: number[] = [];
    for (let i = 0; i < count; i++) {
      const value = Number.parseInt(tokens[cursor + 1 + i], 10);
      if (!Number.isFinite(value) || value < 0 || value >= vertices.count) {
        throw new ImportError("invalid_ply", `PLY 面索引越界：${tokens[cursor + 1 + i]}`);
      }
      ring.push(value);
    }
    cursor += 1 + count;
    for (let i = 1; i + 1 < ring.length; i++) indices.push(ring[0], ring[i], ring[i + 1]);
  }
  return { positions, indices: Uint32Array.from(indices) };
}

function vertexComponent(element: Element, name: string): number {
  const index = element.properties.findIndex((property) => property.name === name && !property.list);
  if (index < 0) {
    throw new ImportError("invalid_ply", `PLY 顶点缺少 ${name} 分量`, "仅支持带 x/y/z 顶点的 PLY");
  }
  return index;
}

function asciiNumber(token: string | undefined, name: string): number {
  const value = Number(token);
  if (token === undefined || !Number.isFinite(value)) {
    throw new ImportError("invalid_ply", `PLY 顶点 ${name} 分量非法`, `无法解析：${token}`);
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* 二进制                                                              */
/* ------------------------------------------------------------------ */

function readBinaryMesh(
  bytes: ArrayBuffer,
  bodyOffset: number,
  vertices: Element,
  faces: Element,
  littleEndian: boolean,
): { positions: Float32Array; indices: Uint32Array } {
  const view = new DataView(bytes, bodyOffset);
  const cursor = { offset: 0 };
  const xIndex = vertexComponent(vertices, "x");
  const yIndex = vertexComponent(vertices, "y");
  const zIndex = vertexComponent(vertices, "z");
  const positions = new Float32Array(vertices.count * 3);

  for (let vertex = 0; vertex < vertices.count; vertex++) {
    for (let property = 0; property < vertices.properties.length; property++) {
      const value = readScalar(view, cursor, vertices.properties[property].type, littleEndian);
      if (property === xIndex) positions[vertex * 3] = value;
      else if (property === yIndex) positions[vertex * 3 + 1] = value;
      else if (property === zIndex) positions[vertex * 3 + 2] = value;
    }
  }

  const indexProperty = faces.properties.find((property) => property.list) ?? null;
  if (!indexProperty?.list) {
    throw new ImportError("invalid_ply", "PLY 面缺少 vertex_indices 列表属性");
  }
  const indices: number[] = [];
  for (let face = 0; face < faces.count; face++) {
    for (const property of faces.properties) {
      if (!property.list) {
        readScalar(view, cursor, property.type, littleEndian);
        continue;
      }
      const count = readScalar(view, cursor, property.list.countType, littleEndian);
      if (count < 3) {
        throw new ImportError("invalid_ply", "PLY 面顶点数不足 3", `第 ${face + 1} 个面`);
      }
      const ring: number[] = [];
      for (let i = 0; i < count; i++) {
        const value = readScalar(view, cursor, property.list.itemType, littleEndian);
        if (value < 0 || value >= vertices.count) {
          throw new ImportError("invalid_ply", `PLY 面索引越界：${value}`);
        }
        ring.push(value);
      }
      for (let i = 1; i + 1 < ring.length; i++) indices.push(ring[0], ring[i], ring[i + 1]);
    }
  }
  return { positions, indices: Uint32Array.from(indices) };
}

function readScalar(
  view: DataView,
  cursor: { offset: number },
  type: ScalarType,
  littleEndian: boolean,
): number {
  const width = BYTE_WIDTH[type];
  if (cursor.offset + width > view.byteLength) {
    throw new ImportError("invalid_ply", "PLY 二进制数据被截断", "文件长度小于头部声明的元素数量");
  }
  const offset = cursor.offset;
  cursor.offset += width;
  switch (type) {
    case "char":
    case "int8":
      return view.getInt8(offset);
    case "uchar":
    case "uint8":
      return view.getUint8(offset);
    case "short":
    case "int16":
      return view.getInt16(offset, littleEndian);
    case "ushort":
    case "uint16":
      return view.getUint16(offset, littleEndian);
    case "int":
    case "int32":
      return view.getInt32(offset, littleEndian);
    case "uint":
    case "uint32":
      return view.getUint32(offset, littleEndian);
    case "float":
    case "float32":
      return view.getFloat32(offset, littleEndian);
    case "double":
    case "float64":
      return view.getFloat64(offset, littleEndian);
    default:
      throw new ImportError("invalid_ply", `PLY 属性类型无法处理：${type}`);
  }
}
