# TODO List for KERF

 - 1.添加GH Actions CI/CD 以及更多守卫（如mojibake guard）
 - 2.编写应用版本管理
 - 3.集成swdraw(SolidCLI)
 - 4.添加更高级、更多的切片参数输入
 - 5.做多核的模型生成，不止OpenSCAD
 - 6.添加.stp .step等更多格式的支持
 - 7.集成XplorePrint的g3d,增强版本管理
 - 8.继续增强AI功能，做到AI控制所有
 - 9.增加装配体与项目管理

## 状态（2026-11-01）

 - 1 ✅ CI/CD 已建：`.github/workflows/ci.yml`（guards / web / server 三 job）+ `release.yml`（打 tag 出安装包）；守卫新增 `scripts/check_mojibake.mjs`、`scripts/version.mjs --check`，聚合入口 `pnpm check`
 - 2 ✅ 版本单一来源：`package.json` 为真值，`server/app_version.py` 供运行时；`pnpm version:set X` 同步 4 个落点，Kerf.exe 补上 Windows 版本资源，壳层页脚回显 v<version>
 - 6 ◐ 本地导入已支持 .obj / .ply / .off（无新依赖，samples 已补齐并纳入走查）；**.step/.stp 未做**——trimesh 读 STEP 依赖 OCC（cadquery-ocp 约 200MB），会撑大 sidecar 与安装包，OpenSCAD 2026.10 也不支持 STEP，需先决定是否引入该依赖
 - 4 ✅ 切片参数已扩到 10 项（首层层高、顶/底壳层数、支撑阈值角、支撑类型、裙边宽度等）：`server/slicers/params.py` 为单一来源，越界拒绝而非钳制，按引擎 ini 键下发并回读 applied/dropped；宪法先行改为 §6.6 封闭清单。Bambu 之外（Orca）本机未装，参数生效性未实测
 - 8 ◐ AI 侧已接入动作总线（`server/bus.py` 一份声明供 UI/AI/MCP 三家）、工作台快照自动注入、任务模式闭环（建模→切片→发送逐步确认）、MCP 工具由总线派生；「控制所有」仍差装配/项目管理类动作入表
 - 3 / 5 / 7 / 9 未动。其中 5（多内核）与 6 的 STEP 卡在同一个 OCC 依赖上
