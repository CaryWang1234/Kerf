import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 乱码守卫：源码必须是无损 UTF-8。
 *
 * 三类真实事故：
 *   1) shell 重定向写文件 → 平台编码（GBK）落盘，中文变成替换字符；
 *   2) UTF-8 字节被按 latin1/cp1252 再编码 → 出现"双重编码"序列；
 *   3) 解码失败留下的 U+FFFD 替换符。
 *
 * 用法：node scripts/check_mojibake.mjs [--verbose]
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".json", ".css",
  ".md", ".py", ".toml", ".iss", ".yml", ".yaml", ".html", ".scad", ".spec", ".txt",
]);

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".next", ".next-walk", ".tmp-browser", ".tmp-slice-test",
  "out", "dist", "build", "installer", ".venv", ".pytest_cache", "__pycache__", ".qoder",
]);

/** 第三方产物：scripts/copy-monaco.mjs 复制进来的 Monaco 构建结果，不归本仓库管 */
const SKIP_PATHS = ["public/monaco/"];

/**
 * 指纹用转义拼出来，避免本脚本自身被判定为乱码（\u00C2 = Â，\u951F\u65A4\u62F7 = 三个 GBK 替换字）。
 */
const SIGNATURES = [
  { pattern: /\u00C2[\u0080-\u00BF]/g, why: "UTF-8 被按 latin1 二次编码" },
  { pattern: /\u00E2\u20AC[\u00AA-\u00BF]/g, why: "UTF-8 被按 cp1252 二次编码" },
  { pattern: /\u00C2[\u00A0-\u00BF]/g, why: "latin1 前缀残留" },
  { pattern: /\u951F\u65A4\u62F7|\u70EB\u70EB\u70EB/g, why: "GBK 解码失败的经典产物" },
  { pattern: /\uFFFD/g, why: "U+FFFD 替换符（解码失败）" },
  { pattern: /[\u0080-\u009F]/g, why: "C1 控制字符（多为错误编码残留）" },
];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith(".") && entry !== ".gitignore") continue;
    if (SKIP_DIRS.has(entry)) continue;
    const path = resolve(dir, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) yield* walk(path);
    else if (EXTENSIONS.has(entry.slice(entry.lastIndexOf(".")))) yield path;
  }
}

const verbose = process.argv.includes("--verbose");
const problems = [];
const checked = [];
let scanned = 0;

function relPath(path) {
  return relative(root, path).split(sep).join("/");
}

for (const path of walk(root)) {
  const rel = relPath(path);
  if (SKIP_PATHS.some((prefix) => rel.startsWith(prefix))) continue;
  scanned += 1;
  const buffer = readFileSync(path);
  const text = buffer.toString("utf8");

  // Buffer.toString 会把非法字节替换成 U+FFFD，所以先用 fatal 解码器判字节合法性
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    problems.push(`${rel}: 不是合法 UTF-8 字节序列`);
    continue;
  }

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    for (const { pattern, why } of SIGNATURES) {
      pattern.lastIndex = 0;
      if (pattern.test(lines[index])) {
        problems.push(`${rel}:${index + 1}: ${why}`);
        break;
      }
    }
  }
  checked.push(rel);
}

if (problems.length > 0) {
  console.error(`[mojibake] ${problems.length} 处编码问题：`);
  for (const problem of problems) console.error(`  x ${problem}`);
  console.error("[mojibake] 修法是直接用 Edit/Write 工具重写该行，不要用 shell 重定向写文件。");
  process.exit(1);
}

console.log(`[mojibake] ${scanned} 个文本文件全部为无损 UTF-8`);
if (verbose) {
  for (const rel of checked) console.log(`  ok ${rel}`);
}
