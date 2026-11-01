import type { Assembly } from "../ir/types";
import { ImportError } from "./common";
import { importGlb } from "./glb";
import { importObj } from "./obj";
import { importOff } from "./off";
import { importPly } from "./ply";
import { importStl } from "./stl";
import type { ImportOptions } from "./common";

export { ImportError } from "./common";
export type { ImportErrorCode, ImportOptions, RawMesh } from "./common";
export { SIMPLIFY_TARGET_RATIO, SIMPLIFY_THRESHOLD_TRIANGLES } from "./common";
export { importGlb, parseGlb } from "./glb";
export type { ParsedGlb } from "./glb";
export { importObj, parseObj } from "./obj";
export type { ParsedObj } from "./obj";
export { importOff, parseOff } from "./off";
export type { ParsedOff } from "./off";
export { importPly, parsePly } from "./ply";
export type { ParsedPly } from "./ply";
export { importStl, parseStl } from "./stl";
export type { ParsedStl } from "./stl";

export type ImportFormat = "stl" | "glb" | "obj" | "ply" | "off";

/** 拖入/选择文件时接受的扩展名，UI 的 accept 列表与这里保持一致 */
export const ACCEPTED_EXTENSIONS = [".stl", ".glb", ".obj", ".ply", ".off"] as const;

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
  // 魔数优先于扩展名：改过名的文件也能正确识别
  if (bytes.byteLength >= 4 && new DataView(bytes).getUint32(0, true) === GLB_MAGIC) {
    return "glb";
  }
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.slice(0, Math.min(bytes.byteLength, 512)))
    .trimStart();
  if (head.startsWith("ply")) return "ply";
  if (/^OFF(\s|$)/i.test(head)) return "off";
  if (/^(COFF|NOFF|NCOFF)(\s|$)/i.test(head)) {
    throw new ImportError(
      "unsupported_format",
      "带逐顶点颜色/法线的 OFF 变体暂不支持",
      "请导出为纯 OFF 或 .stl",
    );
  }
  if (
    extension === "stl" ||
    extension === "glb" ||
    extension === "obj" ||
    extension === "ply" ||
    extension === "off"
  ) {
    return extension as ImportFormat;
  }
  if (/^v\s+\S/m.test(head) || /^vn\s+\S/m.test(head)) return "obj";
  if (looksLikeStl(bytes)) return "stl";
  throw new ImportError(
    "unsupported_format",
    `无法识别的文件格式：${fileName || "（无文件名）"}`,
    `支持 ${ACCEPTED_EXTENSIONS.join(" / ")}`,
  );
}

/** 统一入口：拖入的文件在这里完成格式识别 → 解析 → Assembly */
export async function parseFile(
  file: ImportSource,
  options: ImportOptions = {},
): Promise<Assembly> {
  if (!file.name) {
    throw new ImportError(
      "unsupported_format",
      "文件缺少文件名",
      `请拖入带扩展名的 ${ACCEPTED_EXTENSIONS.join(" / ")}`,
    );
  }
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength === 0) {
    throw new ImportError("empty_file", `文件为空：${file.name}`);
  }
  const format = detectImportFormat(file.name, bytes);
  switch (format) {
    case "stl":
      return importStl(bytes, file.name, options);
    case "glb":
      return importGlb(bytes, file.name, options);
    case "obj":
      return importObj(bytes, file.name, options);
    case "ply":
      return importPly(bytes, file.name, options);
    case "off":
      return importOff(bytes, file.name, options);
  }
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
