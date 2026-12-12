import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const version = pkg.version;
const args = process.argv.slice(2);
const shell = process.platform === "win32";
const stageArg = args.indexOf("--only");
const only = stageArg === -1 ? null : args[stageArg + 1];
const validStages = new Set(["web", "app", "installer"]);

if (args.includes("--help") || args.includes("-h")) {
  console.log(`Kerf 打包命令（当前版本 v${version}）

  pnpm package                前端静态导出 + 桌面包 + Windows 安装包
  pnpm package:app           前端静态导出 + 桌面包（不生成安装包）
  pnpm package:web           仅前端静态导出
  pnpm package:sidecar       仅 PyInstaller 桌面包（需已有 out/）
  pnpm package:installer     仅 Inno Setup 安装包（需已有 dist/Kerf/）
  pnpm package:doctor        检查打包环境，不构建
  pnpm package:verify        核对已有产物，不构建

直接调用：
  node scripts/package-desktop.mjs --only web|app|installer
  node scripts/package-desktop.mjs --no-installer
`);
  process.exit(0);
}
if (stageArg !== -1 && !validStages.has(only)) {
  fail("--only 需要 web、app 或 installer。");
}
if (stageArg !== -1 && args.includes("--no-installer")) {
  fail("--only 与 --no-installer 不能同时使用。");
}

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

function probe(command, commandArgs) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    stdio: "ignore",
    shell,
    encoding: "utf8",
  });
  return result.status === 0;
}

function requireFile(relative, hint) {
  const path = resolve(root, relative);
  if (!existsSync(path)) fail(`${relative} 不存在。${hint}`);
  return path;
}

function hasPython312() {
  const result = spawnSync("python", [
    "-m",
    "uv",
    "run",
    "--no-sync",
    "--directory",
    "server",
    "python",
    "--version",
  ], { cwd: root, encoding: "utf8", shell });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return result.status === 0 && /Python 3\.12\./.test(output);
}

function preflight({ app, installer }) {
  run("node", ["scripts/version.mjs", "--check"]);
  if (app) {
    if (!hasPython312()) fail("项目 Python 3.12 环境未就绪，请运行 python -m uv sync --directory server --group dev。");
    if (!probe("python", ["-m", "uv", "--version"])) fail("找不到 uv，请先安装 uv。");
    requireFile("assets/kerf.ico", "无法生成应用图标。");
  }
  if (installer) {
    requireFile("assets/kerf.ico", "无法生成安装包图标。");
    if (!findIscc()) {
      fail("未找到 Inno Setup 6/7 的 ISCC.exe；安装后重试，或使用 pnpm package:app。");
    }
  }
}

function doctor() {
  if (process.platform !== "win32") fail("桌面安装包目前只支持 Windows。");
  console.log(`[package:doctor] 项目版本 v${version}`);
  const required = [
    ["Node.js", probe("node", ["--version"])],
    ["pnpm", probe("pnpm", ["--version"])],
    ["项目 Python 3.12（uv）", hasPython312()],
    ["uv", probe("python", ["-m", "uv", "--version"])],
    ["应用图标 assets/kerf.ico", existsSync(resolve(root, "assets/kerf.ico"))],
    ["Inno Setup ISCC.exe", Boolean(findIscc())],
  ];
  const artifacts = [
    ["前端产物 out/dev/preview/index.html", existsSync(resolve(root, "out/dev/preview/index.html"))],
    ["桌面包 dist/Kerf/Kerf.exe", existsSync(resolve(root, "dist/Kerf/Kerf.exe"))],
    [`安装包 installer/Kerf-Setup-${version}.exe`, existsSync(resolve(root, `installer/Kerf-Setup-${version}.exe`))],
  ];
  for (const [label, ok] of required) console.log(`${ok ? "ok" : "missing"}  ${label}`);
  console.log("[package:doctor] 已有产物：");
  for (const [label, ok] of artifacts) console.log(`${ok ? "ok" : "not built"}  ${label}`);
  const versionCheck = spawnSync("node", ["scripts/version.mjs", "--check"], {
    cwd: root,
    stdio: "inherit",
    shell,
  });
  if (versionCheck.status !== 0 || required.some(([, ok]) => !ok)) process.exit(1);
  console.log("[package:doctor] 打包环境完整。");
}

function verifyArtifacts() {
  const artifacts = [
    requireFile("out/dev/preview/index.html", "请先运行 pnpm package:web。"),
    requireFile("dist/Kerf/Kerf.exe", "请先运行 pnpm package:app。"),
    requireFile(`installer/Kerf-Setup-${version}.exe`, "请先运行 pnpm package:installer。"),
  ];
  console.log(`[package:verify] 当前版本 v${version}`);
  for (const path of artifacts) {
    const stats = statSync(path);
    if (stats.size === 0) fail(`产物为空：${path}`);
    console.log(`ok  ${path.slice(root.length + 1)}  ${(stats.size / 1024 / 1024).toFixed(1)} MiB`);
  }
  console.log("[package:verify] 产物齐全。");
}

/**
 * Kerf.exe 的 Windows 版本资源（文件属性里的产品名称/版本号）。
 * 由 package.json 的版本生成，避免与安装包、sidecar 三处各写一份。
 */
function writeVersionResource() {
  const numeric = version.split(/[-+]/)[0];
  const parts = numeric.split(".").map((part) => Number.parseInt(part, 10) || 0);
  while (parts.length < 4) parts.push(0);
  const tuple = parts.join(", ");
  const escaped = version.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const body = `# UTF-8
VSVersionInfo(
  ffi=FixedFileInfo(
    filevers=(${tuple}),
    prodvers=(${tuple}),
    mask=0x3f,
    flags=0x0,
    OS=0x40004,
    fileType=0x1,
    subtype=0x0,
    date=(0, 0)
  ),
  kids=[
    StringFileInfo([
      StringTable('040904B0', [
        StringStruct('CompanyName', 'Kerf'),
        StringStruct('FileDescription', 'Kerf - 3D Printing Workbench'),
        StringStruct('FileVersion', '${escaped}'),
        StringStruct('InternalName', 'Kerf'),
        StringStruct('OriginalFilename', 'Kerf.exe'),
        StringStruct('ProductName', 'Kerf'),
        StringStruct('ProductVersion', '${escaped}')
      ])
    ]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
`;
  mkdirSync(resolve(root, "build"), { recursive: true });
  const path = resolve(root, "build/version-info.txt");
  writeFileSync(path, body, "utf8");
  return path;
}

if (args.includes("--doctor")) {
  doctor();
  process.exit(0);
}
if (args.includes("--verify")) {
  verifyArtifacts();
  process.exit(0);
}
if (process.platform !== "win32") {
  fail("桌面安装包目前只支持 Windows。");
}

const buildWeb = only === null || only === "web" || args.includes("--no-installer");
const buildApp = only === null || only === "app" || args.includes("--no-installer");
const buildInstaller = only === null || only === "installer";

preflight({ app: buildApp, installer: buildInstaller });

if (buildWeb) {
  console.log("[package] 1/4 构建前端静态产物（同源 API 模式）…");
  run("pnpm", ["build"], {
    env: {
      NEXT_EXPORT: "1",
      NEXT_PUBLIC_SIDECAR_URL: "",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  });
  requireFile("out/dev/preview/index.html", "Next.js 静态导出不完整。");
}

if (buildApp) {
  if (only === "app") requireFile("out/dev/preview/index.html", "请先运行 pnpm package:web。");
  console.log("[package] 2/4 PyInstaller 打包桌面应用…");
  rmSync(resolve(root, "dist/Kerf"), { recursive: true, force: true });
  const versionInfo = writeVersionResource();
  console.log(`[package]    版本资源 build/version-info.txt ← v${version}`);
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
  ], { env: { KERF_REPO_ROOT: root, KERF_VERSION_INFO: versionInfo } });
  requireFile("dist/Kerf/Kerf.exe", "PyInstaller 未产出桌面包。");
  console.log("[package]    -> dist/Kerf/Kerf.exe");
}

if (buildInstaller) {
  if (only === "installer") requireFile("dist/Kerf/Kerf.exe", "请先运行 pnpm package:app。");
  const iscc = findIscc();
  console.log("[package] 3/4 使用 Inno Setup…");
  console.log(`[package]    -> ${iscc}`);
  console.log(`[package] 4/4 生成安装包（v${version}）…`);
  run(iscc, [`/DMyAppVersion=${version}`, "Kerf_InnoSetup.iss"], { shell: false });
  requireFile(`installer/Kerf-Setup-${version}.exe`, "Inno Setup 未产出安装包。");
  console.log(`[package] 完成：installer/Kerf-Setup-${version}.exe`);
}

if (args.includes("--no-installer")) {
  console.log("[package] 已跳过安装包（--no-installer）。");
}
