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

export interface ParsedStl {
  mesh: RawMesh;
  encoding: "binary" | "ascii";
  triangleCount: number;
}

const BINARY_HEADER_BYTES = 84;
const BINARY_TRIANGLE_BYTES = 50;

/**
 * STL 没有单位字段。
 * DECISION: 按 mm 原样导入，不做任何缩放（CLAUDE.md §4 单位永远 mm）。
 */
export function parseStl(bytes: ArrayBuffer): ParsedStl {
  if (bytes.byteLength === 0) {
    throw new ImportError("empty_file", "STL 文件为空");
  }

  const encoding = detectEncoding(bytes);
  const soup = encoding === "binary" ? readBinary(bytes) : readAscii(bytes);
  const mesh = weldMesh(soup.positions);
  return { mesh, encoding, triangleCount: countTriangles(mesh) };
}

export async function importStl(bytes: ArrayBuffer, fileName: string): Promise<Assembly> {
  const parsed = parseStl(bytes);
  const prepared = await maybeSimplifyMesh(parsed.mesh);
  if (prepared.simplified) {
    console.warn(
      `[kerf:stl] ${fileName} 三角形超过 ${SIMPLIFY_THRESHOLD_TRIANGLES}，` +
        `已减面：${prepared.originalTriangleCount} → ${countTriangles(prepared.mesh)}`,
    );
  }
  return buildAssemblyFromMesh({ fileName, format: "stl", mesh: prepared.mesh });
}

/**
 * 二进制 STL 的字节数严格等于 84 + 50 × 三角形数，用这一点先判二进制，
 * 避免以 "solid" 开头的二进制文件被误判为 ASCII。
 */
function detectEncoding(bytes: ArrayBuffer): "binary" | "ascii" {
  if (bytes.byteLength >= BINARY_HEADER_BYTES) {
    const triangleCount = new DataView(bytes).getUint32(80, true);
    if (BINARY_HEADER_BYTES + triangleCount * BINARY_TRIANGLE_BYTES === bytes.byteLength) {
      return "binary";
    }
  }
  return "ascii";
}

function readBinary(bytes: ArrayBuffer): { positions: Float32Array } {
  const view = new DataView(bytes);
  const triangleCount = view.getUint32(80, true);
  if (triangleCount === 0) {
    throw new ImportError("no_geometry", "STL 中没有三角形", "确认模型不是空文件或点云");
  }
  const expectedBytes = BINARY_HEADER_BYTES + triangleCount * BINARY_TRIANGLE_BYTES;
  if (expectedBytes > bytes.byteLength) {
    throw new ImportError("invalid_stl", "二进制 STL 被截断", `需要 ${expectedBytes} 字节，实际 ${bytes.byteLength}`);
  }

  const positions = new Float32Array(triangleCount * 9);
  let offset = BINARY_HEADER_BYTES;
  let writeOffset = 0;
  for (let triangle = 0; triangle < triangleCount; triangle++) {
    // 面法线跳过：canonical mesh 不存法线，渲染端 flatShading 重新计算
    offset += 12;
    for (let vertex = 0; vertex < 3; vertex++) {
      positions[writeOffset++] = view.getFloat32(offset, true);
      positions[writeOffset++] = view.getFloat32(offset + 4, true);
      positions[writeOffset++] = view.getFloat32(offset + 8, true);
      offset += 12;
    }
    offset += 2; // attribute byte count
  }
  return { positions };
}

function readAscii(bytes: ArrayBuffer): { positions: Float32Array } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    throw new ImportError("invalid_stl", "STL 文本解码失败", "确认文件是二进制或 ASCII STL");
  }

  const values: number[] = [];
  const vertexPattern = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
  let match: RegExpExecArray | null;
  while ((match = vertexPattern.exec(text)) !== null) {
    const x = Number(match[1]);
    const y = Number(match[2]);
    const z = Number(match[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new ImportError("invalid_stl", "ASCII STL 中存在非法坐标", `无法解析：${match[0]}`);
    }
    values.push(x, y, z);
  }

  if (values.length === 0) {
    throw new ImportError(
      "invalid_stl",
      "无法识别的 STL 文件",
      "既不是合法二进制 STL，也没有 ASCII vertex 记录",
    );
  }
  if (values.length % 9 !== 0) {
    throw new ImportError("invalid_stl", "ASCII STL 顶点数不是 3 的倍数", `共解析到 ${values.length / 3} 个顶点`);
  }
  return { positions: Float32Array.from(values) };
}
