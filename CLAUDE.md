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
   例外要说清：用户显式发起的缩放/垫底（`scaleAssemblyPart`、`seatPartOnBed`）是**几何编辑**，
   顶点直接烘焙，单位仍是 mm；它不是被禁止的"运行时单位换算"（那条禁的是代码猜单位、给
   `instance.transform` 挂个缩放却不改 `boundsMm`/`volumeCm3`，让下游读到假尺寸）。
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

工具的纯实现在 `server/tools/*.py`，注册与对外导出统一走动作总线（§6.5）：
`server/bus.py` 里标 `mcp=True` 的命令由 `server/mcp_server.py` 自动登记为 MCP 工具，
**不在 mcp_server.py 里手写工具函数**。每个工具必须：

1. **描述里写明前置检查与禁止行为**（AI 读工具描述来约束自己；总线里放 `usage` 字段）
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

### 6.5 动作总线（唯一实现 + 映射表）

`server/bus.py` 是所有能力的唯一实现处：UI 端点、AI 工具与 MCP 工具都走同一批 handler。
新增能力只在 bus.py 注册一次，`GET /api/commands` 即运行时映射表（下表由它导出）。

规则：
1. 能力差异用标记描述，不许复制实现——`ai_visible`（进不进模型工具清单）、
   `mcp`（导不导出给外部 agent）、`mutating`（手动模式需审批）、
   `confirm`（不可逆，无条件需确认，§8.5）、`needs_workspace`（是否要会话上下文）。
2. `TOOL_SPECS` / `TOOL_META` / `MUTATING_TOOLS` / `CONFIRM_TOOLS` 与 MCP 工具清单
   全部由总线派生，禁止再手写第二份清单（`tests/test_bus.py` + `tests/test_mcp_server.py` 守住这一点）。
3. handler 返回 dict，失败也返回 `{ok:false, stage, error, hint}`，不抛异常给模型循环。
4. 参数按 `params` 的 JSON schema 类型强转并丢弃未声明的键，模型乱传不会漏进 handler。
5. `ToolRunner` 只保留方法签名作为 agent 与测试的打桩位，方法体一律转调总线。
6. 每条命令至少被一个入口可达：`endpoint`、`ai_visible` 或 `mcp`（`inspect_mesh` 只有 MCP，
   所以允许没有端点）。`mcp=True` 必须是无副作用的同步命令：不 `mutating`、不 `confirm`、
   不 `needs_workspace`——外部调用方没有会话，也没有审批门。
7. 模型可读的外部命令用 `usage` 承载「前置检查 / 禁止行为」：内部 agent 有系统提示词约束，
   MCP 调用方没有，所以这些约束只能进工具描述。`mcp_alias` 只用于保住 §6 已发布的工具名。

**当前映射表（26 条：AI 可见 16 · 界面独占 10 · 对外 MCP 6 · 无条件确认 2）**

| 命令 | 标签 | 组 | HTTP 端点 | 模型可见 | MCP | 写操作 |
|---|---|---|---|---|---|---|
| `get_workspace` | 读取工作区 | read | — | 是 | — | 否 |
| `render_model` | 渲染模型 | model | — | 是 | — | 否 |
| `set_param` | 修改参数 | model | — | 是 | — | 是 |
| `set_scad_source` | 改写源码 | model | — | 是 | — | 是 |
| `slice_model` | 切片 | print | — | 是 | — | 否 |
| `send_to_printer` | 发送打印 | print | — | 是 | — | 需确认 |
| `sync_workspace` | 同步工作区 | model | POST /api/ai/sessions/{id}/workspace | 否 | — | 是 |
| `inspect_model` | 检查可打印性 | read | — | 是 | — | 否 |
| `plan_plate` | 一键排盘 | print | — | 是 | — | 否 |
| `todo_manage` | 更新任务清单 | todo | — | 是 | — | 否 |
| `lookup_fastener` | 查询标准件 | read | POST /api/fasteners/lookup | 是 | 是 | 否 |
| `search_models` | 搜索模型 | read | GET /api/models/search | 是 | 是 | 否 |
| `generate_bom` | 生成 BOM | print | POST /api/bom | 是 | 是 | 否 |
| `printer_status` | 读取打印机 | read | GET /api/printers/{kind}/status | 是 | — | 否 |
| `render_source` | 渲染源码 | model | POST /api/render | 否 | 是（对外名 `render_model`） | 否 |
| `inspect_mesh` | 检查网格 | read | — | 否 | 是 | 否 |
| `extract_params` | 解析参数 | read | POST /api/params | 否 | 是 | 否 |
| `fetch_model` | 拉取模型文件 | read | POST /api/models/fetch | 否 | — | 否 |
| `save_history` | 保存版本 | print | POST /api/history | 是 | — | 是 |
| `export_bom` | 导出 BOM | print | POST /api/bom/export | 否 | — | 否 |
| `plate` | 排盘 | print | POST /api/plate | 否 | — | 否 |
| `slice` | 切片 | print | POST /api/slice | 否 | — | 是 |
| `slicer_catalog` | 切片器目录 | read | GET /api/slicers | 是 | — | 否 |
| `slicer_settings` | 切片预设 | print | PUT /api/slicers/settings | 是 | — | 是 |
| `printer_action` | 打印机指令 | print | POST /api/printers/{kind}/action/{action} | 否 | — | 需确认 |
| `printer_upload` | 上传 G-code | print | POST /api/printers/{kind}/upload | 否 | — | 是 |

**工作台快照注入**：三页通过 `useWorkbenchUi` 发布自己的状态，AI 面板打开/状态变化时
用 `lib/ai/context.ts` 压成摘要 POST `/api/ai/sessions/{id}/context`，`build_system_prompt`
渲染成「工作台快照」段。只送摘要（装配尺寸/面数/参数值/BOM/排盘/切片/打印机/切片设置），
源码与网格不外传；超过 20000 字符直接拒绝，防止把上下文当数据通道。
切片产物路径也进快照，所以「界面切完 → AI 发送」这条链不用重新切片。

**AI 一等入口**：`lib/ai/handoff.ts` 是唯一的面板开关 + 一次性请求交接（面板关闭态是卸载的，
所以入口先 `openAiWith(prompt)` 打开面板，面板挂载后取走文本填进输入框并聚焦）。
`components/ai/AskAiButton.tsx` 是各页的入口按钮：**只填不发送**，发起对话永远是用户的决定。
现有入口：导入页评估/失败、建模页渲染失败/可打印性问题、打印页切片失败/切片成功待发送、
BOM 需采购替代、搜索浮层帮我选。发送前若会话源码不等于当前源码，先 `sync_workspace(render:false)`
补一次同步，保证「让 AI 修复」看到的是用户正在改的代码。

**任务模式**（`ChatRequest.taskMode`）：`build_system_prompt` 追加「先 todo_manage 列计划 →
逐步执行 → 失败置 blocked 就停下 → 未全部 done 不说已完成」，轮次上限 8→16，
并把审批模式强制为 manual（sidecar 兜底，不依赖前端传值）。界面的任务模式 chip
同步把审批 chip 拨到手动，避免显示与实际不符。

**能力分界**：AI 面板侧栏 `components/ai/CapabilityBoundary.tsx` 读 `GET /api/commands`
显示「AI 能做 / 只有界面按钮能做 / 对外 MCP / 必须你确认」，数据源就是总线标记。

### 6.6 切片参数表（封闭清单）

切片设置分两层：**预设三选**（机型 machine / 质量档 process / 材料 filament，走
`registry.py` 的发现与继承合并）+ **覆盖参数**（下表）。下表是封闭清单：
加参数=先改本节再改代码，不在表里的键一律不接受。

| 逻辑参数 | 界面标签 | 取值 | Bambu 键（本机预设已核实） | Orca 键 | AI 可调 | 状态 |
|---|---|---|---|---|---|---|
| `layerHeightMm` | 层高 | 0.04–1.0 mm | `layer_height` | `layer_height` | 是 | 已实现 |
| `firstLayerHeightMm` | 首层层高 | 0.04–1.0 mm，≤1.2×层高 | `initial_layer_print_height` | `first_layer_height` | 是 | 已实现 |
| `wallLoops` | 壁数 | 1–8 整数 | `wall_loops` | `wall_loop_count` | 是 | 已实现 |
| `topShellLayers` | 顶壳层数 | 1–20 整数 | `top_shell_layers` | `top_surface_layers` | 是 | 已实现 |
| `bottomShellLayers` | 底壳层数 | 1–20 整数 | `bottom_shell_layers` | `bottom_surface_layers` | 是 | 已实现 |
| `infillPct` | 填充 | 0–100 %（Bambu 值带 `%` 后缀） | `sparse_infill_density` | `sparse_infill_density` | 是 | 已实现 |
| `support` | 支撑 | 开/关 → `"1"`/`"0"` | `enable_support` | `enable_support` | 是 | 已实现 |
| `supportThresholdAngle` | 支撑触发角度 | 10–80° 整数 | `support_threshold_angle` | `support_threshold_angle` | 是 | 已实现 |
| `supportStyle` | 支撑样式 | `default` / `tree_slim` | `support_style` | `support_style` | 是 | 已实现 |
| `brimWidthMm` | Brim 宽度 | 0–30 mm | `brim_width` | `brim_width` | 是 | 已实现 |

键名与取值来自本机 Bambu Studio 实测（`resources/profiles/BBL/process/fdm_process_common.json`
171 键 + `~/AppData/Roaming/BambuStudio/user/*/process/*.json` 7 份），不是凭记忆写的。
Orca 列在同名的前提下未在本机核实（这台机器没装 OrcaSlicer），见规则 3。

实施后的核实状态：层高/填充/支撑是既有行为，两侧都算已核实；新增 7 项只有 `bambu` 已核实，
在 Orca 下切片时会被丢弃，并在切片卡片「本引擎未生效：…」一行显式列出，不静默。
清单与范围由 `GET /api/slicers` 的 `overrideSpecs` 下发，界面 `SlicerCard` 按它渲染控件，
错误文案也取自同一条 `rangeText`（手抄的数字已删掉）。

候选池（想加先从这里的理由写起）：`infill_direction`(0–90)、`top_surface_pattern`、
`seam_position`、`ironing_type`。**速度族永久排除**：BBL 的 `travel_speed` /
`outer_wall_speed` / `default_acceleration` 等是 per-role **数组**（实测 6 段），
写标量会破坏预设结构，因此不进覆盖机制。

规则：

1. **单一来源**：新增 `server/slicers/params.py` 定义这张表（名称/标签/类型/min/max/step/
   单位后缀/enum 白名单/引擎键映射）。`DEFAULT_OVERRIDES`、`normalize_overrides`、
   `slicer_settings` 的 overrides 描述、`GET /api/slicers` 的 `overrideSpecs`、
   打印页 `SlicerCard` 的控件与提示文案全部由它派生。
   当前 `app/dev/print/page.tsx` 里手抄的「层高需在 0.04–1.0 mm 之间」就是第二份清单，
   实施时必须删掉（§6.5 规则 2 的延伸）。
2. **越界就拒，不夹取**：数值按表内 min/max 校验，返回 `{ok:false, stage:"settings", error}`；
   enum 必须命中白名单；表里没有的键丢弃并在响应里回显 `droppedOverrides`，不许静默生效。
3. **引擎差异显式承认**：只写「该引擎已核实的键」。Orca 侧未核实的键在 Orca 下丢弃并说明，
   装过 OrcaSlicer 后用真实预设核实才能启用——不允许拿另一家引擎的键名当事实。
4. **每项都要有回读证据**：新增参数必须补一条「覆盖 → gcode 头部 `; key=value` 回读」断言
   （走查 K10/K11/K12 同款）+ 一条 pytest 范围/枚举校验。没有回读证据就不算暴露成功，
   因为写进 JSON ≠ 引擎认这个键。
5. **上限 12 项**：覆盖参数总数 ≤12。要加第 13 项，必须在本节写明删谁、为什么。
   界面只常驻 4 项（层高/填充/支撑/壁数），其余收进「更多」折叠，不许长成参数墙（§8）。
6. **AI 侧同表**：`slicer_settings` 的 `overrides` 参数描述由本表生成；`mutating=True` 保持不变
   （手动模式与任务模式仍需批准），因为改切片设置会改变最终产物。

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
- 不做 80 个切片参数面板：切片可覆盖参数只能来自 §6.6 的封闭清单（≤12 项，界面常驻 4 项其余折叠），
  预设三选（机型/质量档/材料）不算参数面板；加参数先改 §6.6，不在表里就不接受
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
  - 桌面安装包（SLATE 同款形式）：PyInstaller one-folder + pywebview 内嵌 FastAPI，Inno Setup 生成 installer/Kerf-Setup-<version>.exe；npm/pnpm 命令统一入口 `package`（全量）、`package:app`（前端+桌面包）、`package:web`、`package:sidecar`、`package:installer`，`package:doctor` 预检环境、`package:verify` 核对已有产物；只有用户明确要求时才执行构建
  - 切片管线（Bambu Studio 优先，OrcaSlicer 兼容）：server/slicers/registry.py 发现引擎与预设（继承合并、热床尺寸、按机型/喷嘴过滤），runner.py 无头切片；打印页可选机型/工艺/材料并覆盖层高/填充/支撑（前端串行队列防丢写）
  - AI 模型管理：多 OpenAI 兼容端点 CRUD（密钥掩码、留空不改、清除需显式）、GET /models 探测延迟、Ollama 自动发现；走查脚本验证全链路
  - 走查 harness：.qoder/walk_print_pipeline.py（SLATE 同款 Playwright 走查，自起隔离 sidecar+dev server，53 项断言覆盖打印管线与切片参数表回读、AI 模型管理、快照注入、能力分界/任务模式/入口交接、P3/P4 搜索+BOM+拖拽、版本回显与导入格式，53/53 全绿；截图写系统临时目录，避免 next dev 监听触发整页重载）
  - 版本管理：`server/app_version.py` 为运行时单一来源，package.json 为全局真值；`scripts/version.mjs --print/--check/--set` 同步校验 4 个落点（npm/pyproject/app_version/Inno 默认值），PyInstaller 版本资源由 package-desktop.mjs 按版本生成（Kerf.exe 文件属性可查），壳层页脚显示 v<version>
  - CI/CD：`.github/workflows/ci.yml`（guards：版本一致 + 乱码扫描；web：typecheck + vitest + 静态导出产物校验；server：apt 装 OpenSCAD 后 pytest）与 `release.yml`（打 tag 构建 Windows 安装包发 Release，tag 必须与 package.json 版本一致）
  - `scripts/check_mojibake.mjs`：全仓文本必须是无损 UTF-8，抓非法字节、双重编码序列（Â/â€ 类）、GBK 替换字与 U+FFFD，跳过 Monaco 等第三方产物
  - 导入格式：新增 .obj（v/f、v/vt/vn、负索引、多边形扇形剖分）、.ply（ascii + 二进制大小端，按属性宽度跳读颜色/法线/自定义字段）、.off（实测 trimesh 4.x 不翻 Y，故两边都不翻）；samples/ 补齐 cube-10mm 四格式样例做跨格式一致性回归
  - 动作总线（§6.5）：server/bus.py 用 Command 注册表承载 26 条命令（16 条模型可见），UI 端点、AI 工具与 MCP 共用一份实现；TOOL_SPECS/TOOL_META/MUTATING_TOOLS/CONFIRM_TOOLS 全部派生，ToolRunner 退化为签名适配层，/api/ai/sessions/{id}/workspace 与 AI 工具合并为同一条 sync_workspace 写路径；新增 GET /api/commands 输出运行时映射表
  - MCP 由总线派生：server/mcp_server.py 不再手写工具函数，改为遍历 `mcp=True` 命令合成签名（Annotated + Field 描述）注册，name/description/JSON schema 全部读总线元数据；导出面只允许无副作用的同步命令，`inspect_mesh` 作为唯一「只有 MCP 入口」的命令补回 §6 契约
  - 工作台快照注入：三页用 useWorkbenchUi 发布状态，AI 面板打开/状态变化/发消息前自动 POST /api/ai/sessions/{id}/context（指纹去重、20000 字符上限、只送摘要不送源码与网格），build_system_prompt 渲染成「工作台快照」段；导入件（origin=import，无 SCAD）不再是 AI 盲区；切片产物路径也进快照，界面切完可直接让 AI 发送
  - AI 一等入口：lib/ai/handoff.ts 承载面板开关与一次性请求交接，components/ai/AskAiButton.tsx 是各页入口（导入评估/导入失败、建模渲染失败/可打印性问题、打印切片失败/切片成功待发送、BOM 需采购替代、搜索帮我选）；只填输入框不代发，发消息前自动补一次 sync_workspace(render:false) 保证 AI 看的是当前源码
  - 闭环任务模式：`taskMode` 贯穿 chip→SSE 请求→build_system_prompt（先 todo 计划、逐步执行、失败置 blocked 即停、未 done 不说完成），审批强制 manual、工具轮次 8→16；slice_model/send_to_printer 接入总线，send_to_printer 标 confirm 且只允许发送切片产物目录内的 G-code（gcodePath 是模型可填参数，不加目录约束一次确认就能外传本机任意文件）
  - 能力分界：AI 侧栏 CapabilityBoundary.tsx 读 GET /api/commands，展示「AI 可做 / 只有界面能做 / 对外 MCP / 必须你确认」，计数与标记同源
  - 切片参数表（§6.6 落地）：新增 server/slicers/params.py 作为唯一清单（10 项：层高/填充/支撑/壁数 常驻，首层层高/顶壳/底壳/支撑触发角度/支撑样式/Brim 宽度收进「更多」），DEFAULT_OVERRIDES、normalize_overrides、slicer_settings 描述、GET /api/slicers 的 overrideSpecs、界面控件与错误文案全部由它派生；切片结果回显 appliedOverrides/droppedOverrides，未核实的引擎键丢弃并在界面列出，越界一律拒绝不夹取
  - P3 搜拉模型：统一 search_models（Printables/Thingiverse/MakerWorld token 门控 + 本地标准件库/历史项目）、/api/models/search|fetch、trimesh 转 GLB；前端搜索浮层（双页），模型导入追加 Part+Instance（跨渲染保留），标准件嵌入 bom() 源码
  - P4 BOM：OpenSCAD bom() 宏预注入 + BOM_ITEM stderr 解析（同名合并）、/api/bom + /api/bom/export（CSV/SpreadsheetML）+ /api/history；BOM 面板（需打印/需采购）、保存版本、PDF 打印视图（/dev/bom 带三视图缩略图）、爆炸图 + BOM 序号标注
in_progress: []
blocked:
  - "TODO.md #6 的 .step/.stp：trimesh 读 STEP 需要 OCC（cadquery-ocp，约 200MB wheel），会显著撑大 sidecar 与安装包；OpenSCAD 2026.10 也不支持 STEP 导入/导出。装依赖前不动工"
next_action: "§6.6 已实施并验收（走查 53/53、vitest 71、pytest 118、pnpm check 全绿）：切片覆盖参数从 3 项扩到 10 项，清单单一来源 server/slicers/params.py。剩余：装 OrcaSlicer 后核实 Orca 侧 7 个键名；真实模型端到端跑一次任务模式闭环；P1/P2 阶段验收（§7）"
known_issues:
  - 首次推 .github/workflows/* 会被 Git Credential Manager 拒绝（凭据缺 workflow scope）；需在 GitHub 网页端或用带 workflow 的令牌推送
  - CI 的 server job 用 apt 装的 OpenSCAD（发行版偏旧），若渲染断言因版本差异失败，改装官方 AppImage
  - 走查截图必须写在项目目录之外：写进 .qoder/ 会被 next dev 文件监听捕获并触发整页重载，表现为 AI 面板中途关闭
  - drei Html（React 19）卸载时序脆弱：AssemblyViewer 的 PartMesh 必须用稳定 key（name#index）就地复用，勿改回随机 UUID，否则重建装配时抛 removeChild pageerror
  - server/ai 与 P1/P2 相关代码已提前存在，但尚未经过阶段验收
  - AI agent 目前只有模拟测试，尚未做真实模型端到端验收
  - 桌面壳实际使用 pywebview（与 SLATE 一致），与 §3 锁定的 Tauri 2 不一致，待人工定稿
  - 走查脚本依赖本机已安装 Bambu Studio/OrcaSlicer；pytest 需在 server/ 目录下用 server/.venv 运行
  - 走查运行期间**任何**项目目录写入都会触发 next dev 整页重载，表现为随机在某一步抛「page is navigating」或等待超时：截图与日志都要写到系统临时目录，跑动时不要编辑仓库、也不要跑会落 `__pycache__`/`tsbuildinfo` 的命令
  - MakerWorld 为非官方接口（Bearer 令牌从浏览器请求头取），随平台版本可能失效
```

每次对话结束前更新本段。

---

*最后更新：2026-11-01*