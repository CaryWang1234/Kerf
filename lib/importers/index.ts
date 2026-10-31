import type { Assembly } from "../ir/types";
import { ImportError } from "./common";
import { importGlb } from "./glb";
import { importStl } from "./stl";

export { ImportError } from "./common";
export type { ImportErrorCode, RawMesh } from "./common";
export { SIMPLIFY_TARGET_RATIO, SIMPLIFY_THRESHOLD_TRIANGLES } from "./common";
export { importGlb, parseGlb } from "./glb";
export type { ParsedGlb } from "./glb";
export { importStl, parseStl } from "./stl";
export type { ParsedStl } from "./stl";

export type ImportFormat = "stl" | "glb";

/** File 的子集，便于 Node 测试直接构造 */
export interface ImportSource {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

const GLB_MAGIC = 0x46546c67;

export function detectImportFormat(fileName: string, bytes: ArrayBuffer): ImportFormat {
  const extension = fileName.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";

  if (extension === "gltf") {
    throw new ImportError(
      "unsupported_format",
      ".gltf（JSON 文本）暂不支持",
      "请导出为 .glb 二进制后重试",
    );
  }
  // 魔数优先于扩展名：改过名的 GLB 也能正确识别
  if (bytes.byteLength >= 4 && new DataView(bytes).getUint32(0, true) === GLB_MAGIC) {
    return "glb";
  }
  if (extension === "stl" || extension === "glb") {
    return extension;
  }
  if (looksLikeStl(bytes)) {
    return "stl";
  }
  throw new ImportError(
    "unsupported_format",
    `无法识别的文件格式：${fileName || "（无文件名）"}`,
    "P0 仅支持 .stl 和 .glb",
  );
}

/** 统一入口：拖入的文件在这里完成格式识别 → 解析 → Assembly */
export async function parseFile(file: ImportSource): Promise<Assembly> {
  if (!file.name) {
    throw new ImportError("unsupported_format", "文件缺少文件名", "请拖入带扩展名的 .stl 或 .glb");
  }
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength === 0) {
    throw new ImportError("empty_file", `文件为空：${file.name}`);
  }
  const format = detectImportFormat(file.name, bytes);
  return format === "stl" ? importStl(bytes, file.name) : importGlb(bytes, file.name);
}

function looksLikeStl(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength >= 84) {
    const triangleCount = new DataView(bytes).getUint32(80, true);
    if (84 + triangleCount * 50 === bytes.byteLength) return true;
  }
  const head = new TextDecoder("utf-8")
    .decode(bytes.slice(0, Math.min(bytes.byteLength, 512)))
    .trimStart()
    .toLowerCase();
  return head.startsWith("solid");
}
