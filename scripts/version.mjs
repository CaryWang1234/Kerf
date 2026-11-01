import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 版本单一来源 = package.json 的 version。
 * 其余落点（pyproject / app_version.py / Inno 默认值）由本脚本同步，
 * CI 用 `--check` 守住一致性，避免安装包、sidecar 与前端各自漂移。
 *
 *   node scripts/version.mjs --print
 *   node scripts/version.mjs --check
 *   node scripts/version.mjs --set 0.2.0
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const read = (relative) => readFileSync(resolve(root, relative), "utf8");

const SITES = [
  {
    file: "package.json",
    label: "npm",
    match: (text) => /"version"\s*:\s*"([^"]+)"/.exec(text),
    replace: (text, version) => text.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${version}$3`),
  },
  {
    file: "server/pyproject.toml",
    label: "python 包",
    match: (text) => /^version\s*=\s*"([^"]+)"/m.exec(text),
    replace: (text, version) => text.replace(/^(version\s*=\s*")([^"]+)(")/m, `$1${version}$3`),
  },
  {
    file: "server/app_version.py",
    label: "sidecar 运行时",
    match: (text) => /APP_VERSION\s*=\s*"([^"]+)"/.exec(text),
    replace: (text, version) => text.replace(/(APP_VERSION\s*=\s*")([^"]+)(")/, `$1${version}$3`),
  },
  {
    file: "Kerf_InnoSetup.iss",
    label: "安装包默认值",
    match: (text) => /#define MyAppVersion "([^"]+)"/.exec(text),
    replace: (text, version) => text.replace(/(#define MyAppVersion ")([^"]+)(")/, `$1${version}$3`),
  },
];

function collect() {
  return SITES.map((site) => {
    const text = read(site.file);
    const found = site.match(text);
    return { ...site, text, version: found ? found[1] : null };
  });
}

const args = process.argv.slice(2);
const mode = args.includes("--set") ? "set" : args.includes("--check") ? "check" : "print";

if (mode === "set") {
  const target = args[args.indexOf("--set") + 1];
  if (!target || !SEMVER.test(target)) {
    console.error(`[version] --set 需要合法语义版本，例如 0.2.0（收到：${target ?? "空"}）`);
    process.exit(1);
  }
  for (const site of collect()) {
    const next = site.replace(site.text, target);
    if (next !== site.text) {
      writeFileSync(resolve(root, site.file), next, "utf8");
      console.log(`[version] ${site.file}: ${site.version ?? "（未匹配）"} → ${target}`);
    }
  }
  console.log(`[version] 全部落点已设为 ${target}`);
  process.exit(0);
}

const rows = collect();
const truth = rows.find((row) => row.file === "package.json")?.version ?? null;
if (!truth || !SEMVER.test(truth)) {
  console.error(`[version] package.json 的 version 非法：${truth ?? "缺失"}`);
  process.exit(1);
}

let drifted = false;
for (const row of rows) {
  if (row.version === null) {
    console.error(`x    ${row.file}：找不到 ${row.label} 的版本字段`);
    drifted = true;
  } else if (row.version !== truth) {
    console.error(`x    ${row.file}：${row.version} ≠ package.json 的 ${truth}`);
    drifted = true;
  } else if (mode === "print") {
    console.log(`ok   ${row.file}  ${row.version}`);
  }
}

if (mode === "print") {
  console.log(`\n当前版本 v${truth}`);
  process.exit(0);
}
if (drifted) {
  console.error(`[version] 落点不一致，运行：node scripts/version.mjs --set ${truth}`);
  process.exit(1);
}
console.log(`[version] ${rows.length} 个落点一致，均为 v${truth}`);
