import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "node_modules/monaco-editor/min/vs");
const destination = resolve(root, "public/monaco/vs");

if (!existsSync(source)) {
  console.error("[monaco] 找不到 node_modules/monaco-editor/min/vs，先运行 pnpm install");
  process.exit(1);
}

mkdirSync(resolve(root, "public/monaco"), { recursive: true });
cpSync(source, destination, { recursive: true });
console.log("[monaco] 已复制到 public/monaco/vs");
