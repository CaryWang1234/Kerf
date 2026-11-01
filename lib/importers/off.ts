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

export interface ParsedOff {
  mesh: RawMesh;
  triangleCount: number;
  vertexCount: number;
}

/**
 * OFF 文本网格。
 * DECISION: 不做 Y 翻转。OFF 社区约定 Y 向下，但服务端把搜索到的 .off 转 GLB 用的是
 * trimesh 4.x，实测它也不翻转（samples/cube-10mm.off 与 .obj 顶点集一致）；
 * 两边都不翻，拖入件与搜索件才是同一个朝向。单位按 mm 原样导入。
 */
export function parseOff(text: string, fileName: string): ParsedOff {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    throw new ImportError("invalid_off", "OFF 文件为空", `确认文件内容：${fileName}`);
  }
  const magic = tokens[0].toUpperCase();
  if (magic !== "OFF") {
    throw new ImportError(
      "invalid_off",
      `不是纯文本 OFF 文件：${tokens[0]}`,
      "COFF/NOFF 带逐顶点颜色或法线，请导出为纯 OFF 或 STL",
    );
  }
  const headerIndex = 1;
  const vertexCount = Number.parseInt(tokens[headerIndex], 10);
  const faceCount = Number.parseInt(tokens[headerIndex + 1], 10);
  if (!Number.isFinite(vertexCount) || !Number.isFinite(faceCount) || vertexCount < 0 || faceCount < 0) {
    throw new ImportError("invalid_off", "OFF 头部计数非法", "期望形如 OFF / 顶点数 面数 边数");
  }
  if (vertexCount === 0) {
    throw new ImportError("invalid_off", "OFF 中没有顶点", "文件可能是空模型");
  }
  if (faceCount === 0) {
    throw new ImportError("invalid_off", "OFF 中没有面", "只有顶点（点云）无法生成可打印网格");
  }

  const positions = new Float32Array(vertexCount * 3);
  let cursor = headerIndex + 3;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const x = Number(tokens[cursor]);
    const y = Number(tokens[cursor + 1]);
    const z = Number(tokens[cursor + 2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new ImportError("invalid_off", "OFF 顶点坐标非法", `第 ${vertex + 1} 个顶点：${tokens[cursor]}`);
    }
    positions[vertex * 3] = x;
    positions[vertex * 3 + 1] = y;
    positions[vertex * 3 + 2] = z;
    cursor += 3;
  }

  const indices: number[] = [];
  for (let face = 0; face < faceCount; face++) {
    const count = Number.parseInt(tokens[cursor], 10);
    if (!Number.isFinite(count) || count < 3) {
      throw new ImportError("invalid_off", "OFF 面记录非法", `第 ${face + 1} 个面的顶点数不足 3`);
    }
    const ring: number[] = [];
    for (let i = 0; i < count; i++) {
      const value = Number.parseInt(tokens[cursor + 1 + i], 10);
      if (!Number.isFinite(value) || value < 0 || value >= vertexCount) {
        throw new ImportError("invalid_off", `OFF 面索引越界：${tokens[cursor + 1 + i]}`);
      }
      ring.push(value);
    }
    cursor += 1 + count;
    // 多边形按扇形三角剖分，绕序保持与文件一致
    for (let i = 1; i + 1 < ring.length; i++) indices.push(ring[0], ring[i], ring[i + 1]);
  }

  const mesh = weldMesh(Float32Array.from(positions), Uint32Array.from(indices));
  return { mesh, triangleCount: countTriangles(mesh), vertexCount };
}

export async function importOff(bytes: ArrayBuffer, fileName: string): Promise<Assembly> {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const parsed = parseOff(text, fileName);
  const prepared = await maybeSimplifyMesh(parsed.mesh);
  if (prepared.simplified) {
    console.warn(
      `[kerf:off] ${fileName} 三角形超过 ${SIMPLIFY_THRESHOLD_TRIANGLES}，` +
        `已减面：${prepared.originalTriangleCount} → ${countTriangles(prepared.mesh)}`,
    );
  }
  return buildAssemblyFromMesh({ fileName, format: "off", mesh: prepared.mesh });
}
