# CLAUDE.md — Kerf 项目宪法

> 本文件为 AI 常驻上下文。所有对话开始前必读。
> 标注 🔒 的部分 AI **禁止修改**，只读。需要改动必须由人类提出并人工编辑。

## 1. 项目定位

**Kerf** —— 从想法到实物的一体化工程工作台，面向 3D 打印原型/结构验证/治具夹具场景。

**一句话**：代码化建模 + AI 辅助 + 确定性 BOM + 一键打出，四者共享一个统一 IR。

**不是**：
- 不是通用机械 CAD（不做草图/约束求解/工程图/尺寸链）
- 不是切片器（复用 OrcaSlicer CLI）
- 不是打印管理平台（只做「从设计到打出」的最短路径）
- 不是纯聊天工具（AI 的每次修改必须可 diff、可预览、可撤销）

## 2. 三条哲学（越界即错）

1. **一切输入归一，一切输出共享。** 导入模型 / AI 生成 / 代码建模 / 搜拉模型，四条入口全部转成 `Assembly`，下游管线只写一遍。
2. **AI 负责「话」和「找」，代码负责「数」和「准」。** 尺寸、数量、料号、体积、耗时永远来自确定性计算或真实数据库。AI 只做建议、解释、搜索、生成建模源码。
3. **每一件东西都可回溯。** 源码可看、参数可调、BOM 可追、打印记录可查。任何不可回溯的黑盒输出都是 bug。

## 3. 技术栈（已锁定，不要提议更换）

| 层 | 选型 |
|---|---|
| 桌面壳 | Tauri 2（🔒 见 §8） |
| 前端 | Next.js 15 App Router + React 19 + TypeScript strict |
| 3D | `@react-three/fiber` + `@react-three/drei` |
| 实时布尔 | `manifold3d` WASM |
| 状态 | Zustand + Immer |
| 样式 | Tailwind CSS v4 + shadcn/ui |
| 后端 Sidecar | Python 3.12 + FastAPI（PyInstaller 打包） |
| MCP | Python `mcp` SDK（与 sidecar 同进程） |
| 数据库 | SQLite + Drizzle ORM |
| 实时 | WebSocket（打印状态/渲染进度） |
| 建模内核 | OpenSCAD（默认）→ build123d（flag）→ Blender（flag） |
| 切片 | 前端 cura-wasm（预览）+ 后端 OrcaSlicer CLI（正式） |
| 几何校验 | trimesh + manifold3d |
| 打印机 | Moonraker（Klipper）REST + WS；其他协议 P5 后再议 |
| 包管理 | pnpm（前端）+ uv（Python） |
| 测试 | Vitest（前端）+ pytest（后端） |

**当前阶段：P0（见 §7）。在 P0 验收通过前，不要写任何 UI 组件。**

## 4. 统一 IR 🔒

`lib/ir/types.ts` 是全项目宪法，**AI 禁止修改**。所有数据必须先过 Zod 校验。

```ts
// 见 lib/ir/types.ts —— 结构摘要（以文件为准）
interface Assembly {
  id: string;
  name: string;
  units: "mm";              // 永远 mm
  up: "Z";                  // 永远 Z 轴向上
  parts: Part[];
  instances: Instance[];    // 单个零件也是 qty:1 的 instance
  bomConfig: BomConfig;
  metadata: { createdAt: Date; version: number; parentVersion?: string };
}

interface Part {
  id: string;
  name: string;
  representations: { [K in KernelId]?: KernelRep };  // 多内核并存
  activeKernel: KernelId;
  canonicalMesh: MeshRef;
  material: MaterialRef;
  volumeCm3: number;
  printability: PrintabilityReport;
  provenance: {
    kind: "import" | "ai-gen" | "code-cad" | "library";
    editable: boolean;
    regenerable: boolean;
    originUrl?: string;
    lineage: string[];
  };
  printHistory?: PrintRecord[];
  dirty: boolean;           // true 时 BOM 禁止导出
}

interface Instance {
  id: string;
  partId: string;
  transform: Mat4;
  qty: number;
  assemblyId?: string;      // 支持嵌套子装配
}
```

**IR 的四个硬约束：**
1. 单位永远 mm，不做运行时单位转换。
2. 坐标系永远 Z-up，热床原点在左前角。
3. 任何输入（STL/GLB/3MF/AI 生成/OpenSCAD）必须先转 `Assembly` 才能进入下游。
4. 新增字段必须更新 Zod schema + 迁移脚本，且经人类确认。

## 5. 内核抽象层（KAL）🔒

`lib/kernels/types.ts` 的 `ModelKernel` 接口**禁止修改**。新增内核只能新增实现文件，不能改接口。

```ts
interface ModelKernel {
  id: "scad" | "b123d" | "bpy";
  name: string;
  fileExt: string;
  capabilities: KernelCapability[];
  render(src: string, params: Record<string, any>): Promise<RenderResult>;
  validate(result: RenderResult): Promise<PrintabilityReport>;
  extractParams(src: string): ParamDef[];
  extractBom(src: string, stderr: string): BomItem[];
}
```

**P1 只实现 `scad` 内核。** `b123d`、`bpy` 的注册位预留但 `throw new Error("not implemented")`。

## 6. MCP 工具规范

所有工具定义在 `server/tools/*.py`。每个工具必须：

1. **docstring 写明前置检查与禁止行为**（AI 读工具描述来约束自己）
2. 输入输出用 Pydantic model 校验
3. 每个工具配一个可直接手测的 CLI 入口：`python -m tools.xxx --help`
4. 失败时返回结构化错误 `{ ok: false, stage, stderr_tail, hint }`，**stderr 只保留最后 2000 字符 + 首个 ERROR 行**

**P1 必须实现的工具（最小集）：**

```
render_model(kernel, src, params) → { mesh, images, report }
lookup_fastener(family, spec) → FastenerSpec
inspect_mesh(meshRef) → PrintabilityReport
extract_params(partId) → ParamDef[]
```

**工具 docstring 模板：**

```python
@mcp.tool()
def render_model(kernel: str, src: str, params: dict = None) -> dict:
    """渲染建模源码为 mesh，返回三视图 + 几何报告。

    前置检查：
      - 标准件必须通过 lookup_fastener 查询尺寸，禁止凭记忆写螺丝/轴承参数
      - 所有标准件必须用 bom() 宏包裹，格式见 §7.3

    禁止行为：
      - 不要在一次调用里渲染超过 1 个模型
      - 不要在 src 中使用魔法数字，关键尺寸必须参数化（// [min:max] 格式）

    返回 report 若 manifold=false 或 min_wall<0.8，
    你必须修改 src 后重新调用，不要直接交付。
    """
```

## 7. 路线图与验收标准

**每阶段结束必须通过验收才能进入下一阶段。AI 不要提前实现下一阶段的功能。**

### P0 · 骨架（当前）

- [ ] `lib/ir/types.ts` + Zod schema（🔒 人类手写）
- [ ] `importers/stl.ts`、`importers/glb.ts` → 输出 `Assembly`
- [ ] R3F 场景：热床网格 220×220mm + OrbitControls + 渲染 `Assembly`
- [ ] `/dev/preview` 路由：拖入 STL/GLB 能显示

**验收**：导入 STL 和 GLB，`console.log(assembly)` 的结构完全一致（除 provenance）。

### P1 · 建模核心

- [ ] OpenSCAD kernel（后端 CLI 调用）
- [ ] 4 个 MCP 工具（§6 最小集）
- [ ] 参数面板：解析 `// [min:max]` 自动生成滑块
- [ ] Monaco 源码编辑器 + 即时重渲染
- [ ] AI 建模闭环：自然语言 → 源码 → 渲染 → 三视图视觉校验 → 修 → 确认

**验收**：输入「做一个能卡在 22mm 管上的手机支架，角度 45°」，3 轮内产出通过 manifold + 壁厚校验的模型，且参数面板可拖动改尺寸。

### P2 · 一键生产

- [ ] Moonraker adapter（`getStatus/uploadFile/startPrint/pause/cancel/subscribeStatus`）
- [ ] OrcaSlicer CLI 调用
- [ ] 装配自动 nesting（间距 ≥5mm，按材料分组）
- [ ] 文件命名 `{assemblyId}_{partName}_{hash}.gcode`

**验收**：8 零件装配一键排盘 → 生成 G-code → 推送 → 空跑（不加热）→ 状态机正确。

### P3 · 搜拉模型

- [ ] 统一 `search_models` 接口（Printables / Thingiverse / 标准件库 / 历史项目）
- [ ] 拖入视口 → 自动下载转 GLB → 创建 Instance
- [ ] 标准件拖入 = 在当前 Part 嵌入 `bom()` 包裹的代码

**验收**：搜「M3 沉头螺丝」→ 拖入 → 底部 BOM 出现该行。

### P4 · BOM

- [ ] `bom()` OpenSCAD 宏 + `BOM_ITEM|` stderr 解析
- [ ] `generate_bom` 工具（dirty 检查前置）
- [ ] UI 分区：需打印 / 需采购
- [ ] 导出 CSV / XLSX / PDF（带缩略图）
- [ ] 爆炸图 + BOM 序号标注

**验收**：改一个参数 → BOM 数量/质量自动更新 → 导出 PDF，行号对得上爆炸图。

### P5 · 多核 + AI 生模型

- [ ] build123d 内核（feature flag）
- [ ] Meshy/Tripo 作为 importer（`editable: false`）

## 8. 禁止事项（硬红线）

**AI 在任何阶段都不得：**

1. 修改 `lib/ir/types.ts`、`lib/kernels/types.ts`、`src-tauri/` 下的任何文件 🔒
2. 在 UI 层直接 `fetch` 打印机 IP —— 必须走 `lib/printers/adapter.ts` 接口
3. 用 AI 生成 BOM 的数量、料号、体积 —— 这些只来自确定性计算
4. 凭记忆生成标准件尺寸 —— 必须调 `lookup_fastener`
5. 自动执行不可逆操作（拆件、删除 Part、开始打印）—— 必须用户确认
6. 一次对话改超过 3 个文件 —— 改动范围大就拆分
7. 引入 §3 之外的新依赖 —— 需要理由并经人类确认
8. 写「看起来对但没跑过」的代码 —— 每个功能必须附手测步骤

**UI 层禁止：**
- 不做独立全屏聊天窗口（对话必须锚定在选中对象上）
- 不做 80 个切片参数面板（只暴露 5 个：层高、填充、支撑、材料、质量档）
- 不做自动保存（用户手动「保存版本」）

## 9. Vibe Coding 工作流

### 每次对话的固定动作

1. **确认当前阶段**：我现在在 P0/P1/…，只做该阶段的事
2. **声明改动范围**：这次会改哪几个文件，先列出来
3. **产出可验收的最小闭环**：能跑、能看、能点
4. **附手测步骤**：用户怎么验证这次改动是对的

### 三个必须的验证环节

1. **语法层**：`pnpm typecheck` + `pytest` 通过
2. **几何层**：`inspect_mesh` 的 `manifold=true`、`min_wall≥0.8`
3. **视觉层**：三视图喂给多模态模型做视觉校验

### 双 AI 交叉审查

对涉及以下内容的代码，必须另开会话做 review：
- 3D 数学（坐标系变换、矩阵）
- 单位换算
- 异步竞态（文件上传、打印状态轮询）
- OpenSCAD/build123d 的 selector 谓词

Review 提示词：
> 「审查以下代码中关于 {STL 单位换算 / 坐标系变换 / 并发上传 / edges 选择器} 的部分，列出具体行号和错误假设，不要重写代码。」

### 出错时的排查顺序

1. 看 sidecar CLI 能否独立跑通（`python -m tools.xxx --help`）
2. 看 MCP 工具的原始返回值（不是 UI 显示的结果）
3. 看 `stderr` 尾部 2000 字符
4. 看模型三视图是否正常
5. 最后才怀疑 UI

## 10. 目录结构（约定）

```
kerf/
├── CLAUDE.md                    # 本文件
├── app/                         # Next.js 前端
│   ├── (workspace)/             # 主工作台
│   ├── dev/                     # 每个组件的独立 demo 路由（必须）
│   └── api/                     # Route Handlers（仅轻量）
├── components/
│   ├── viewport/                # 3D 视口
│   ├── params/                  # 参数面板
│   ├── bom/                     # BOM 表格
│   └── ai/                      # AI 对话（锚定对象）
├── lib/
│   ├── ir/                      # 🔒 统一 IR + Zod
│   ├── kernels/                 # 🔒 KAL 接口 + 实现
│   ├── importers/               # STL/GLB/3MF/AI → Assembly
│   ├── printers/                # adapter 接口 + Moonraker 实现
│   └── bom/                     # 确定性提取
├── server/                      # Python sidecar
│   ├── main.py                  # FastAPI + MCP 同进程
│   ├── tools/                   # MCP 工具（每个配 __main__ CLI）
│   ├── kernels/                 # OpenSCAD/build123d/Blender 调用
│   ├── geometry/                # trimesh 校验
│   └── data/fasteners.json      # 标准件真实尺寸库
├── src-tauri/                   # 🔒 Rust 壳，AI 只读
└── data/                        # 本地 SQLite
```

**每个 `components/` 下的组件必须有一个 `/dev/xxx` 路由能单独跑。** 这是排错的生命线。

## 11. 命名与代码风格

- 文件：kebab-case（`render-model.ts`）
- 组件：PascalCase
- 函数：camelCase
- Python：snake_case
- 所有 3D 尺寸变量带单位后缀：`wallMm`、`holeDiaMm`、`plateWidthMm`
- 所有时间变量带单位：`printTimeMin`、`durationMs`
- 注释用中文，代码标识符用英文
- 关键决策写 `// DECISION:` 前缀，方便日后追溯

## 12. 当前状态

```yaml
stage: P0
completed:
  - lib/ir/types.ts + Zod schema（AI 起草，待人工定稿）
  - importers/stl.ts、importers/glb.ts → Assembly（二进制/ASCII STL、内嵌 BIN GLB、节点烘焙、米转 mm、Y-up 转 Z-up、超 50 万面自动减面）
  - R3F 场景：220×220mm 热床 + OrbitControls + Assembly 渲染
  - /dev/preview 路由：拖入 STL/GLB 显示并输出 bbox/三角面/体积
  - 统一结构测试：STL 与 GLB 导入结果除 provenance 外完全一致
  - 桌面安装包（SLATE 同款形式）：PyInstaller one-folder + pywebview 内嵌 FastAPI，Inno Setup 生成 installer/Kerf-Setup-<version>.exe
  - 切片管线（Bambu Studio 优先，OrcaSlicer 兼容）：server/slicers/registry.py 发现引擎与预设（继承合并、热床尺寸、按机型/喷嘴过滤），runner.py 无头切片；打印页可选机型/工艺/材料并覆盖层高/填充/支撑（前端串行队列防丢写）
  - AI 模型管理：多 OpenAI 兼容端点 CRUD（密钥掩码、留空不改、清除需显式）、GET /models 探测延迟、Ollama 自动发现；走查脚本验证全链路
  - 走查 harness：.qoder/walk_print_pipeline.py（SLATE 同款 Playwright 走查，自起隔离 sidecar+dev server，27 项断言覆盖打印管线、AI 模型管理与 P3/P4 搜索+BOM，27/27 全绿）
  - P3 搜拉模型：统一 search_models（Printables/Thingiverse/MakerWorld token 门控 + 本地标准件库/历史项目）、/api/models/search|fetch、trimesh 转 GLB；前端搜索浮层（双页），模型导入追加 Part+Instance（跨渲染保留），标准件嵌入 bom() 源码
  - P4 BOM：OpenSCAD bom() 宏预注入 + BOM_ITEM stderr 解析（同名合并）、/api/bom + /api/bom/export（CSV/SpreadsheetML）+ /api/history；BOM 面板（需打印/需采购）、保存版本、PDF 打印视图（/dev/bom 带三视图缩略图）、爆炸图 + BOM 序号标注
in_progress: []
blocked: []
next_action: "P3/P4 已验收（走查 27/27 全绿）；后续按 §7 路线图推进下一阶段"
known_issues:
  - drei Html（React 19）卸载时序脆弱：AssemblyViewer 的 PartMesh 必须用稳定 key（name#index）就地复用，勿改回随机 UUID，否则重建装配时抛 removeChild pageerror
  - server/ai 与 P1/P2 相关代码已提前存在，但尚未经过阶段验收
  - AI agent 目前只有模拟测试，尚未做真实模型端到端验收
  - 桌面壳实际使用 pywebview（与 SLATE 一致），与 §3 锁定的 Tauri 2 不一致，待人工定稿
  - 走查脚本依赖本机已安装 Bambu Studio/OrcaSlicer；pytest 需在 server/ 目录下用 server/.venv 运行
  - MakerWorld 为非官方接口（Bearer 令牌从浏览器请求头取），随平台版本可能失效
```

每次对话结束前更新本段。

---

*最后更新：2026-10-31*