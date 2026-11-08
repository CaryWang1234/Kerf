# TODO List for KERF

## 未完成（2026-11-01 清理）

 - 3.集成 swdraw（SolidCLI）
 - 5.多内核模型生成（不止 OpenSCAD）与 6.STEP/.stp 支持——两件卡在同一颗依赖：trimesh 读 STEP 需要 OCC（cadquery-ocp ≈200MB），会撑大 sidecar 与安装包，OpenSCAD 2026.10 也不读 STEP。要先决定这颗依赖是否引入
 - 7.集成 XplorePrint 的 g3d，增强版本管理
 - 8.AI 控制所有——动作总线 / 任务模式 / MCP 由总线派生已就位，仍差装配与项目管理类动作入表
 - 9.装配体管理（零件之外的装配层级；项目管理已完成，见下）
 - 实用化 P1：打印机/切片器配置向导（Bambu SDK bridge / Moonraker，需真机验收）；导入单位 sanity（英寸/米来源的提示或覆盖）；装配手动摆放/对齐（并入 9）
 - 未实测的尾巴：Orca 引擎的切片参数生效性（本机只有 Bambu）

## 已完成

 - 1 CI/CD 与守卫、2 版本单一来源、4 切片参数 10 项（§6.6 封闭清单）、6 的本地导入部分（.obj/.ply/.off）
 - 跨页零件状态：三页共用 `lib/workbench` 单例，「渲染」才是认领当前零件的动作，挂载不再冲掉导入件
 - 零件工具与导入透明度：缩放、垫底到 Z=0、减面阈值可见可关；缩放/垫底/减面的事实写进 `provenance.lineage` 并在界面显示，meshopt 减不动时不再报成已减面
 - 品牌标改为「立方体＋斜锯缝＋太阳」，页面与打包图标由 `assets/logo/saw/build_family.py` 同源生成，带防漂移断言
 - 项目与流程：项目落到 sidecar（`server/projects.py`，原子写 + 最近项目指针），打开/刷新自动恢复，700ms 防抖自动保存；左栏改成带实时状态的 导入→建模→打印 流程，新建/切换/改名项目；页面移除示例兜底，空状态给出下一步

细节看 git log 与 CLAUDE.md；本文件只留还没做的事。
