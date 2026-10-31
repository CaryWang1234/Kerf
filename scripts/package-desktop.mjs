import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const version = pkg.version;
const skipInstaller = process.argv.includes("--no-installer");
const shell = process.platform === "win32";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell: options.shell ?? shell,
    env: { ...process.env, ...options.env },
  });
  if (result.status !== 0) {
    console.error(`[package] 失败：${command} ${args.join(" ")}`);
    process.exit(result.status ?? 1);
  }
}

function fail(message) {
  console.error(`[package] ${message}`);
  process.exit(1);
}

function findIscc() {
  if (process.env.ISCC && existsSync(process.env.ISCC)) return process.env.ISCC;
  const candidates = [
    "C:/Program Files/Inno Setup 7/ISCC.exe",
    "C:/Program Files (x86)/Inno Setup 7/ISCC.exe",
    "C:/Program Files/Inno Setup 6/ISCC.exe",
    "C:/Program Files (x86)/Inno Setup 6/ISCC.exe",
  ];
  const probe = spawnSync("where", ["ISCC.exe"], { shell: true, encoding: "utf8" });
  const found = (probe.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  if (found && existsSync(found)) return found;
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

if (process.platform !== "win32") {
  fail("桌面安装包目前只支持 Windows。");
}
if (!existsSync(resolve(root, "assets/kerf.ico"))) {
  fail("缺少 assets/kerf.ico，无法生成应用图标与安装包。");
}

console.log("[package] 1/4 构建前端静态产物（同源 API 模式）…");
run("pnpm", ["build"], {
  env: {
    NEXT_EXPORT: "1",
    NEXT_PUBLIC_SIDECAR_URL: "",
    NEXT_TELEMETRY_DISABLED: "1",
  },
});
if (!existsSync(resolve(root, "out/dev/preview/index.html"))) {
  fail("Next.js 静态导出缺少 out/dev/preview/index.html。");
}

console.log("[package] 2/4 PyInstaller 打包桌面应用…");
rmSync(resolve(root, "dist/Kerf"), { recursive: true, force: true });
run("python", [
  "-m",
  "uv",
  "run",
  "--directory",
  "server",
  "python",
  "-m",
  "PyInstaller",
  "kerf-desktop.spec",
  "--noconfirm",
  "--clean",
  "--distpath",
  "../dist",
  "--workpath",
  "../build/desktop",
], { env: { KERF_REPO_ROOT: root } });
if (!existsSync(resolve(root, "dist/Kerf/Kerf.exe"))) {
  fail("PyInstaller 未产出 dist/Kerf/Kerf.exe。");
}
console.log("[package]    -> dist/Kerf/Kerf.exe");

if (skipInstaller) {
  console.log("[package] 已跳过安装包（--no-installer）。");
  process.exit(0);
}

console.log("[package] 3/4 查找 Inno Setup…");
const iscc = findIscc();
if (!iscc) {
  fail("未找到 Inno Setup 6/7 的 ISCC.exe；安装后重试或先运行 --no-installer。");
}
console.log(`[package]    -> ${iscc}`);

console.log(`[package] 4/4 生成安装包（v${version}）…`);
run(iscc, [`/DMyAppVersion=${version}`, "Kerf_InnoSetup.iss"], { shell: false });
const installer = resolve(root, `installer/Kerf-Setup-${version}.exe`);
if (!existsSync(installer)) {
  fail("Inno Setup 未产出安装包。");
}
console.log(`[package] 完成：installer/Kerf-Setup-${version}.exe`);
