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

export interface ParsedObj {
  mesh: RawMesh;
  triangleCount: number;
  vertexCount: number;
}

/**
 * Wavefront OBJ 只取几何：v / f 记录。
 * DECISION: 忽略 vt/vn/使用材质与多对象分组——Kerf 的 canonicalMesh 只存三角网格，
 * 法线由渲染端 flatShading 重算；单位按 mm 原样导入（CLAUDE.md §4）。
 */
export function parseObj(text: string, fileName: string): ParsedObj {
  const positions: number[] = [];
  const indices: number[] = [];
  let vertexCount = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const [keyword, ...rest] = line.split(/\s+/);

    if (keyword === "v") {
      const x = Number(rest[0]);
      const y = Number(rest[1]);
      const z = Number(rest[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new ImportError("invalid_obj", "OBJ 顶点记录含非法数值", `无法解析：${line}`);
      }
      positions.push(x, y, z);
      vertexCount += 1;
      continue;
    }

    if (keyword === "f") {
      // 面索引是 1 基的，负数表示相对当前顶点数；v/vt/vn 只取第一段
      const ring = rest.map((token) => {
        const raw = Number.parseInt(token.split("/")[0], 10);
        if (!Number.isFinite(raw) || raw === 0) {
          throw new ImportError("invalid_obj", "OBJ 面索引非法", `无法解析：${line}`);
        }
        const index = raw > 0 ? raw - 1 : vertexCount + raw;
        if (index < 0 || index >= vertexCount) {
          throw new ImportError(
            "invalid_obj",
            `OBJ 面索引越界：${raw}`,
            "文件可能被截断，或顶点记录在面记录之后",
          );
        }
        return index;
      });
      if (ring.length < 3) {
        throw new ImportError("invalid_obj", "OBJ 存在少于 3 个顶点的面", `无法解析：${line}`);
      }
      // 多边形按扇形三角剖分，保持与导出端一致的绕序
      for (let i = 1; i + 1 < ring.length; i++) {
        indices.push(ring[0], ring[i], ring[i + 1]);
      }
    }
  }

  if (vertexCount === 0) {
    throw new ImportError("invalid_obj", "OBJ 中没有顶点", `确认文件是 .obj 而不是 .mtl：${fileName}`);
  }
  if (indices.length === 0) {
    throw new ImportError("invalid_obj", "OBJ 中没有面记录", "只有顶点（点云）无法生成可打印网格");
  }

  const mesh = weldMesh(Float32Array.from(positions), Uint32Array.from(indices));
  return { mesh, triangleCount: countTriangles(mesh), vertexCount };
}

export async function importObj(bytes: ArrayBuffer, fileName: string): Promise<Assembly> {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const parsed = parseObj(text, fileName);
  const prepared = await maybeSimplifyMesh(parsed.mesh);
  if (prepared.simplified) {
    console.warn(
      `[kerf:obj] ${fileName} 三角形超过 ${SIMPLIFY_THRESHOLD_TRIANGLES}，` +
        `已减面：${prepared.originalTriangleCount} → ${countTriangles(prepared.mesh)}`,
    );
  }
  return buildAssemblyFromMesh({ fileName, format: "obj", mesh: prepared.mesh });
}
