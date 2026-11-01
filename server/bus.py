"""动作总线：UI 端点、AI 工具与 MCP 工具共用的唯一实现与元数据来源。

一条命令 = 映射表的一行：UI 入口 → HTTP 端点 → 这里的 handler → 模型可见的工具名。
新增能力只写一次；UI 与 AI 的差异用 Command 上的标记描述（ai_visible / mcp /
mutating / confirm / needs_workspace），而不是各维护一份实现。

约定：
  - handler 返回 dict，失败也是 dict（{ok:false, stage, error, hint}），不抛给调用方；
  - 需要会话工作区的命令从 RunContext 拿 workspace，持久化回调由调用方注入，
    因此本模块不依赖 ai.store，UI 侧可以无会话直接复用同一批 handler；
  - 参数按 Command.params 的 JSON schema 类型强制转换，未声明的键忽略。
"""

from __future__ import annotations

import asyncio
import inspect
import urllib.parse
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import search as search_module
from bom import to_csv, to_spreadsheetml
from plate import BED_SIZE_MM, KernelError, nest, summarize_plate, wire_items
from printers import bambu as bambu_printer
from printers import moonraker as moonraker_printer
from slicers import params as slicer_params
from slicers import registry as slicer_registry
from slicers import runner as slicer_runner
from tools import extract_params as params_tool
from tools import generate_bom as bom_tool
from tools import inspect_mesh as mesh_tool
from tools import lookup_fastener as fastener_tool
from tools import render_model as render_tool

IDENTITY_MAT4 = [
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
]

MAX_SOURCE_CHARS = 200_000


@dataclass
class RunContext:
    """一次命令执行的会话上下文。UI 直连时是空上下文。"""

    session_id: str = ""
    workspace: dict = field(default_factory=dict)
    persist: Callable[[], None] | None = None
    save_mesh: Callable[[list[float], list[int]], None] | None = None
    load_mesh: Callable[[], dict | None] | None = None
    apply_todos: Callable[[str, list[dict]], list[dict]] | None = None
    changed: bool = False
    todos_changed: bool = False

    def mark_changed(self) -> None:
        self.changed = True

    def mark_todos_changed(self) -> None:
        self.todos_changed = True

    def write(self) -> None:
        if self.persist is not None:
            self.persist()

    def store_mesh(self, positions: list[float], indices: list[int]) -> None:
        if self.save_mesh is not None:
            self.save_mesh(positions, indices)

    def mesh(self) -> dict | None:
        return self.load_mesh() if self.load_mesh is not None else None

    def todos(self, action: str, items: list[dict]) -> list[dict]:
        if self.apply_todos is None:
            return []
        return self.apply_todos(action, items)


@dataclass(frozen=True)
class Command:
    name: str
    label: str
    group: str
    description: str
    handler: Callable[[dict, RunContext], Any]
    params: dict = field(default_factory=dict)
    required: tuple[str, ...] = ()
    mutating: bool = False
    confirm: bool = False
    needs_workspace: bool = False
    ai_visible: bool = True
    ai_hidden: tuple[str, ...] = ()
    mcp: bool = False
    mcp_alias: str = ""
    usage: str = ""
    endpoint: str = ""

    @property
    def is_async(self) -> bool:
        return inspect.iscoroutinefunction(self.handler)

    def llm_parameters(self) -> dict:
        properties = {
            key: spec
            for key, spec in self.params.items()
            if key not in self.ai_hidden
        }
        required = [key for key in self.required if key not in self.ai_hidden]
        return {
            "type": "object",
            "properties": properties,
            "required": required,
        }

    def mcp_tool_name(self) -> str:
        return self.mcp_alias or self.name

    def mcp_description(self) -> str:
        """外部 agent 没有系统提示，前置检查与禁止行为只能写进工具描述。"""
        return f"{self.description}\n\n{self.usage}" if self.usage else self.description


COMMANDS: dict[str, Command] = {}


def command(
    *,
    name: str,
    label: str,
    group: str,
    description: str,
    params: dict | None = None,
    required: tuple[str, ...] = (),
    mutating: bool = False,
    confirm: bool = False,
    needs_workspace: bool = False,
    ai_visible: bool = True,
    ai_hidden: tuple[str, ...] = (),
    mcp: bool = False,
    mcp_alias: str = "",
    usage: str = "",
    endpoint: str = "",
) -> Callable:
    def decorate(handler: Callable) -> Callable:
        if name in COMMANDS:
            raise ValueError(f"命令重复注册：{name}")
        COMMANDS[name] = Command(
            name=name,
            label=label,
            group=group,
            description=description,
            handler=handler,
            params=params or {},
            required=required,
            mutating=mutating,
            confirm=confirm,
            needs_workspace=needs_workspace,
            ai_visible=ai_visible,
            ai_hidden=ai_hidden,
            mcp=mcp,
            mcp_alias=mcp_alias,
            usage=usage,
            endpoint=endpoint,
        )
        return handler

    return decorate


def _cast(value: Any, kind: str | None) -> Any:
    if kind == "string":
        return value if isinstance(value, str) else str(value)
    if kind == "number":
        return float(value)
    if kind == "integer":
        return int(value)
    if kind == "boolean":
        if isinstance(value, str):
            return value.strip().lower() in {"1", "true", "yes", "on"}
        return bool(value)
    return value


def bind_arguments(spec: Command, arguments: dict) -> tuple[dict, str | None]:
    """按命令 schema 收敛并强转参数；返回 (可用参数, 错误信息)。"""
    bound: dict[str, Any] = {}
    for key, schema in spec.params.items():
        if key not in arguments or arguments[key] is None:
            continue
        try:
            bound[key] = _cast(arguments[key], schema.get("type"))
        except (TypeError, ValueError) as error:
            return {}, f"参数 {key} 类型错误：{error}"
    for key in spec.required:
        if key not in bound:
            return {}, f"缺少必填参数：{key}"
    return bound, None


_bind = bind_arguments


def _failure(stage: str, error: str, hint: str = "") -> dict:
    return {"ok": False, "stage": stage, "error": error, "hint": hint}


def _require_workspace(ctx: RunContext) -> dict | None:
    if not ctx.session_id or not ctx.workspace:
        return _failure("context", "该命令需要会话工作区", "请先创建 AI 会话或从建模页同步")
    return None


async def run(name: str, arguments: dict, ctx: RunContext | None = None) -> dict:
    """异步入口：AI 工具循环用这条，内部自动把同步 handler 挪出事件循环。"""
    spec = COMMANDS.get(name)
    if spec is None:
        return _failure("command", f"未知命令：{name}")
    bound, error = _bind(spec, arguments)
    if error:
        return _failure("args", error)
    context = ctx or RunContext()
    try:
        if spec.is_async:
            return await spec.handler(bound, context)
        return await asyncio.to_thread(spec.handler, bound, context)
    except KernelError as error:
        return _failure(error.stage, error.message, getattr(error, "hint", ""))
    except Exception as error:  # handler 不许把异常抛给模型循环
        return _failure("command", f"{type(error).__name__}: {error}")


def run_sync(name: str, arguments: dict, ctx: RunContext | None = None) -> dict:
    """同步入口：REST 端点与桌面壳用。异步命令必须走 run()。"""
    spec = COMMANDS.get(name)
    if spec is None:
        return _failure("command", f"未知命令：{name}")
    if spec.is_async:
        return _failure("command", f"命令 {name} 是异步的，请走 bus.run()")
    bound, error = _bind(spec, arguments)
    if error:
        return _failure("args", error)
    try:
        return spec.handler(bound, ctx or RunContext())
    except KernelError as error:
        return _failure(error.stage, error.message, getattr(error, "hint", ""))
    except Exception as error:
        return _failure("command", f"{type(error).__name__}: {error}")


# --------------------------------------------------------------------------- #
# 元数据视图（映射表、模型工具列表、审批门控）                                  #
# --------------------------------------------------------------------------- #


def catalog() -> list[dict]:
    return [
        {
            "name": spec.name,
            "label": spec.label,
            "group": spec.group,
            "description": spec.description,
            "mutating": spec.mutating,
            "confirm": spec.confirm,
            "needsWorkspace": spec.needs_workspace,
            "aiVisible": spec.ai_visible,
            "mcp": spec.mcp,
            "endpoint": spec.endpoint,
            "async": spec.is_async,
        }
        for spec in COMMANDS.values()
    ]


def tool_specs() -> list[dict]:
    """模型可见命令 → OpenAI function schema（顺序即注册顺序）。"""
    return [
        {
            "type": "function",
            "function": {
                "name": spec.name,
                "description": spec.description,
                "parameters": spec.llm_parameters(),
            },
        }
        for spec in COMMANDS.values()
        if spec.ai_visible
    ]


def tool_meta() -> dict[str, dict]:
    return {
        spec.name: {"label": spec.label, "group": spec.group}
        for spec in COMMANDS.values()
        if spec.ai_visible
    }


def mcp_commands() -> list[Command]:
    """MCP 面向外部 agent，只暴露无需会话、不写状态的确定性能力。"""
    return [spec for spec in COMMANDS.values() if spec.mcp]


def mutating_tools() -> set[str]:
    return {spec.name for spec in COMMANDS.values() if spec.ai_visible and spec.mutating}


def confirm_tools() -> set[str]:
    """不可逆动作：无论审批模式如何都必须用户确认（CLAUDE.md §8.5）。"""
    return {spec.name for spec in COMMANDS.values() if spec.ai_visible and spec.confirm}


# --------------------------------------------------------------------------- #
# 建模：会话工作区（AI 与 /api/ai/sessions/{id}/workspace 共用）               #
# --------------------------------------------------------------------------- #


def _apply_render(ctx: RunContext, source: str, values: dict[str, float]) -> dict:
    result = render_tool.render_model("scad", source, values, with_images=False)
    ctx.workspace["source"] = source
    ctx.workspace["params"] = params_tool.extract_params(source)
    ctx.workspace["values"] = values
    ctx.mark_changed()
    if not result.get("ok"):
        ctx.workspace["render"] = {
            "ok": False,
            "stage": result.get("stage", "render"),
            "error": result.get("error", "渲染失败"),
            "hint": result.get("hint", ""),
            "stderrTail": result.get("stderrTail", ""),
        }
        ctx.write()
        return {
            "ok": False,
            "stage": result.get("stage", "render"),
            "error": result.get("error", "渲染失败"),
            "hint": result.get("hint", ""),
            "stderrTail": result.get("stderrTail", ""),
        }

    ctx.store_mesh(result["mesh"]["positions"], result["mesh"]["indices"])
    report = result["report"]
    summary = {
        "boundsMm": result["boundsMm"],
        "sizeMm": _size(result["boundsMm"]),
        "triangleCount": report["triangleCount"],
        "manifold": report["manifold"],
        "watertight": report["watertight"],
        "minWallMm": report["minWallMm"],
        "volumeCm3": report["volumeCm3"],
        "issues": report["issues"],
        "durationMs": result["durationMs"],
        "bomItems": result.get("bomItems", []),
    }
    ctx.workspace["render"] = {"ok": True, **summary}
    ctx.workspace["meshVersion"] = int(ctx.workspace.get("meshVersion", 0)) + 1
    # 几何变了，之前的排盘不再成立
    ctx.workspace["plate"] = None
    ctx.write()
    return {"ok": True, "render": summary, "values": values}


def _size(bounds: dict | None) -> list[float] | None:
    if not bounds:
        return None
    low = bounds.get("min")
    high = bounds.get("max")
    if not low or not high:
        return None
    return [round(float(high[index]) - float(low[index]), 2) for index in range(3)]


@command(
    name="get_workspace",
    label="读取工作区",
    group="read",
    description="读取当前工作区的完整 OpenSCAD 源码、参数、当前值、最近一次渲染与排盘摘要。改源码前先调用它。",
    needs_workspace=True,
)
def _get_workspace(_: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    return {
        "ok": True,
        "modelName": ctx.workspace.get("modelName"),
        "source": ctx.workspace.get("source", ""),
        "params": ctx.workspace.get("params", []),
        "values": ctx.workspace.get("values", {}),
        "render": ctx.workspace.get("render"),
        "plate": ctx.workspace.get("plate"),
        "slice": ctx.workspace.get("slice"),
        "print": ctx.workspace.get("print"),
        "meshVersion": ctx.workspace.get("meshVersion", 0),
    }


@command(
    name="render_model",
    label="渲染模型",
    group="model",
    description="用当前源码与参数渲染，更新 3D 视图并返回包围盒、三角面数、manifold、最小壁厚与体积。改完源码或参数后必须调用。",
    needs_workspace=True,
)
def _render_model(_: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    source = str(ctx.workspace.get("source", ""))
    values = {str(key): float(value) for key, value in (ctx.workspace.get("values") or {}).items()}
    return _apply_render(ctx, source, values)


@command(
    name="set_param",
    label="修改参数",
    group="model",
    description="修改一个已注解参数（// [min:max]）并自动重渲染。参数超出范围会被夹到合法区间。",
    params={
        "name": {"type": "string", "description": "参数名，如 pipeDiaMm"},
        "value": {"type": "number", "description": "目标数值（mm 或其他模型单位）"},
    },
    required=("name", "value"),
    mutating=True,
    needs_workspace=True,
)
def _set_param(arguments: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    name = arguments["name"]
    value = arguments["value"]
    definitions = {
        item["name"]: item
        for item in params_tool.extract_params(ctx.workspace.get("source", ""))
    }
    definition = definitions.get(name)
    if definition is None:
        return _failure("params", f"参数不存在：{name}", "先调用 get_workspace 查看可用参数名")
    low = float(definition["min"])
    high = float(definition["max"])
    clamped = max(low, min(high, float(value)))
    try:
        source = params_tool.rewrite_param(ctx.workspace.get("source", ""), name, clamped)
    except ValueError as error:
        return _failure("params", str(error))
    values = dict(ctx.workspace.get("values") or {})
    values[name] = clamped
    result = _apply_render(ctx, source, values)
    if result.get("ok"):
        result["note"] = (
            f"{name} 已设为 {clamped:g} mm"
            + ("" if clamped == float(value) else f"（请求值 {value:g} 超出范围，已夹紧）")
        )
    return result


@command(
    name="set_scad_source",
    label="改写源码",
    group="model",
    description="替换当前 OpenSCAD 源码并自动重渲染。用于结构性修改；只改数值参数时优先用 set_param。",
    params={"source": {"type": "string", "description": "完整的新 OpenSCAD 源码"}},
    required=("source",),
    mutating=True,
    needs_workspace=True,
)
def _set_scad_source(arguments: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    source = arguments["source"]
    if not source.strip():
        return _failure("source", "源码为空")
    if len(source) > MAX_SOURCE_CHARS:
        return _failure("source", f"源码超过 {MAX_SOURCE_CHARS} 字符")
    definitions = params_tool.extract_params(source)
    values = {item["name"]: float(item["value"]) for item in definitions}
    return _apply_render(ctx, source, values)


@command(
    name="slice_model",
    label="切片",
    group="print",
    description="把当前零件复制 N 件排盘并切片成 G-code，返回文件名、耗时与产物路径。切片是本地可重复动作，不会启动打印。",
    params={
        "count": {"type": "integer", "description": "件数，1-12，默认 1"},
        "partName": {"type": "string", "description": "产物名，默认取模型名"},
    },
    needs_workspace=True,
)
def _slice_model(arguments: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    render = ctx.workspace.get("render")
    if not render or not render.get("ok"):
        return _failure("slice", "还没有可用于切片的网格", "先调用 render_model")
    if ctx.mesh() is None:
        return _failure("slice", "网格文件缺失", "重新渲染")
    copies = max(1, min(12, int(arguments.get("count", 1))))
    name = str(ctx.workspace.get("modelName") or "part")
    assembly = _session_assembly(ctx, copies, "default")
    items = wire_items(assembly)
    result = slicer_runner.slice_plate(
        items,
        ctx.session_id or "session",
        str(arguments.get("partName") or Path(name).stem or "plate"),
    )
    if result.get("ok"):
        ctx.workspace["slice"] = {
            "ok": True,
            "engine": result.get("engineLabel") or result.get("engine"),
            "file": result.get("filename"),
            "gcodePath": result.get("gcodePath"),
            "printTime": result.get("printTime"),
            "gcodeBytes": result.get("gcodeBytes"),
            "copies": copies,
        }
        ctx.mark_changed()
        ctx.write()
        result["note"] = (
            f"{copies} 件已切片：{result.get('filename')}，预计 {result.get('printTime')}"
        )
    return result


@command(
    name="send_to_printer",
    label="发送打印",
    group="print",
    description="上传切片产物并开始打印。不可逆动作，必须用户确认；未确认前不要声称已发送。",
    params={
        "kind": {"type": "string", "enum": ["bambu", "moonraker"]},
        "gcodePath": {
            "type": "string",
            "description": "缺省用最近一次 slice_model 的产物；界面切完的产物路径在工作台快照里",
        },
    },
    required=("kind",),
    mutating=True,
    confirm=True,
)
async def _send_to_printer(arguments: dict, ctx: RunContext) -> dict:
    kind = arguments["kind"]
    slice_result = ctx.workspace.get("slice") or {}
    path = str(arguments.get("gcodePath") or slice_result.get("gcodePath") or "")
    if not path:
        return _failure("print", "还没有可发送的切片产物", "先调用 slice_model，或把界面切片产物的路径传给 gcodePath")
    file = Path(path).resolve()
    # gcodePath 是模型可以随便填的参数：只允许发送切片产物目录里的文件，
    # 否则一次确认就能把本机任意文件传给打印机。
    output_dir = slicer_runner.gcode_output_dir().resolve()
    if not file.is_relative_to(output_dir):
        return _failure(
            "print",
            f"只能发送切片产物目录里的 G-code：{output_dir}",
            "先调用 slice_model 生成本次产物",
        )
    if not file.is_file():
        return _failure("print", f"切片文件不存在：{file.name}", "重新调用 slice_model")
    data = file.read_bytes()
    if kind == "bambu":
        uploaded = await asyncio.to_thread(bambu_printer.upload, file.name, data)
    elif kind == "moonraker":
        uploaded = await moonraker_printer.moonraker_upload(file.name, data)
    else:
        return _failure("printer", f"未知打印机：{kind}")
    if not uploaded.get("ok"):
        return uploaded
    remote = (
        uploaded.get("remotePath")
        or (uploaded.get("result") or {}).get("remotePath")
        or file.name
    )
    if kind == "bambu":
        started = await asyncio.to_thread(bambu_printer.action, "start", remote)
    else:
        started = await moonraker_printer.moonraker_action("start", remote)
    if started.get("ok"):
        ctx.workspace["print"] = {"kind": kind, "remotePath": remote, "file": file.name}
        ctx.mark_changed()
        ctx.write()
        started["note"] = f"已发送到 {kind}：{file.name}"
    return started


@command(
    name="sync_workspace",
    label="同步工作区",
    group="model",
    description="接收建模页的源码与参数写入会话工作区，并按需重渲染。",
    params={
        "source": {"type": "string"},
        "values": {"type": "object"},
        "modelName": {"type": "string"},
        "render": {"type": "boolean"},
    },
    mutating=True,
    needs_workspace=True,
    ai_visible=False,
    endpoint="POST /api/ai/sessions/{id}/workspace",
)
def _sync_workspace(arguments: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    source = str(arguments.get("source", ctx.workspace.get("source", "")))
    if len(source) > MAX_SOURCE_CHARS:
        return _failure("source", f"源码超过 {MAX_SOURCE_CHARS} 字符")
    values = {str(key): float(value) for key, value in (ctx.workspace.get("values") or {}).items()}
    for name, value in (arguments.get("values") or {}).items():
        values[str(name)] = float(value)
        try:
            source = params_tool.rewrite_param(source, str(name), float(value))
        except ValueError:
            # 源码正在编辑、行已变化时忽略本次改写，与建模页行为一致
            pass
    if arguments.get("modelName") is not None:
        ctx.workspace["modelName"] = arguments["modelName"]
    ctx.workspace["source"] = source
    ctx.workspace["params"] = params_tool.extract_params(source)
    ctx.workspace["values"] = values
    ctx.mark_changed()
    ctx.write()
    if not arguments.get("render", True):
        return {"ok": True}
    return _apply_render(ctx, source, values)


@command(
    name="inspect_model",
    label="检查可打印性",
    group="read",
    description="返回最近一次渲染的可打印性报告：manifold、水密、法线、最小壁厚、体积与问题列表。",
    needs_workspace=True,
)
def _inspect_model(_: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    render = ctx.workspace.get("render")
    if not render:
        return _failure("inspect", "还没有渲染结果", "先调用 render_model")
    if not render.get("ok"):
        return _failure("inspect", render.get("error", "最近一次渲染失败"), render.get("hint", ""))
    return {
        "ok": True,
        "report": {
            "manifold": render.get("manifold"),
            "watertight": render.get("watertight"),
            "minWallMm": render.get("minWallMm"),
            "volumeCm3": render.get("volumeCm3"),
            "triangleCount": render.get("triangleCount"),
            "issues": render.get("issues", []),
        },
        "boundsMm": render.get("boundsMm"),
    }


def _session_assembly(ctx: RunContext, copies: int, material: str) -> dict:
    part_id = "part-1"
    name = ctx.workspace.get("modelName", "part")
    return {
        "id": ctx.session_id,
        "name": name,
        "units": "mm",
        "up": "Z",
        "parts": [
            {
                "id": part_id,
                "name": name,
                "material": {"id": material or "default"},
                "canonicalMesh": ctx.mesh(),
            }
        ],
        "instances": [
            {"id": "plate-instance", "partId": part_id, "transform": IDENTITY_MAT4, "qty": copies}
        ],
    }


@command(
    name="plan_plate",
    label="一键排盘",
    group="print",
    description="把当前零件复制 N 件并在 220×220 热床上按 5mm 间距排盘。返回每件位置与占用尺寸。",
    params={
        "count": {"type": "integer", "description": "件数，1-12，默认 8"},
        "material": {"type": "string", "description": "材料分组标识，默认 default"},
    },
    needs_workspace=True,
)
def _plan_plate(arguments: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    render = ctx.workspace.get("render")
    if not render or not render.get("ok"):
        return _failure("plate", "还没有可用于排盘的网格", "先调用 render_model")
    if ctx.mesh() is None:
        return _failure("plate", "网格文件缺失", "重新渲染")
    copies = max(1, min(12, int(arguments.get("count", 8))))
    assembly = _session_assembly(ctx, copies, str(arguments.get("material", "default")))
    items = wire_items(assembly)
    summary = summarize_plate(items, nest(items))
    summary["bedMm"] = BED_SIZE_MM
    ctx.workspace["plate"] = summary
    ctx.mark_changed()
    ctx.write()
    return {
        "ok": True,
        "plate": summary,
        "note": f"{summary['count']} 件已排入 {BED_SIZE_MM:g}×{BED_SIZE_MM:g} 热床",
    }


@command(
    name="todo_manage",
    label="更新任务清单",
    group="todo",
    description="维护当前会话的任务清单。init 重置，add 追加，update 改状态，remove 删除，clear 清空。",
    params={
        "action": {"type": "string", "enum": ["init", "add", "update", "remove", "clear"]},
        "items": {
            "type": "array",
            "description": "init/add: [{content}]；update: [{id,status}]；remove: [{id}]",
            "items": {"type": "object"},
        },
    },
    required=("action",),
    needs_workspace=True,
)
def _todo_manage(arguments: dict, ctx: RunContext) -> dict:
    missing = _require_workspace(ctx)
    if missing:
        return missing
    action = arguments["action"]
    if action not in {"init", "add", "update", "remove", "clear"}:
        return _failure("todo", f"不支持的动作：{action}")
    todos = ctx.todos(action, arguments.get("items") or [])
    ctx.mark_todos_changed()
    return {"ok": True, "todos": todos}


# --------------------------------------------------------------------------- #
# UI 与 AI 共用的确定性能力                                                    #
# --------------------------------------------------------------------------- #


@command(
    name="lookup_fastener",
    label="查询标准件",
    group="read",
    description="查询标准件真实尺寸，禁止凭记忆填写。",
    params={
        "family": {"type": "string", "description": "标准件族，当前仅支持 socket_head_cap（ISO 4762）"},
        "spec": {"type": "string", "description": "规格，M3x8 或 M3 格式"},
    },
    required=("family", "spec"),
    mcp=True,
    usage=(
        "前置检查：spec 用 M3x8 或 M3 格式。\n"
        "禁止行为：不要凭记忆写螺丝尺寸；写入源码或 bom() 宏的数值必须来自本工具返回。"
    ),
    endpoint="POST /api/fasteners/lookup",
)
def _lookup_fastener(arguments: dict, _: RunContext) -> dict:
    return fastener_tool.lookup_fastener(arguments["family"], arguments["spec"])


@command(
    name="search_models",
    label="搜索模型",
    group="read",
    description="搜索模型：本地标准件库/历史项目 + Printables/Thingiverse/MakerWorld。",
    params={
        "query": {"type": "string", "description": "搜索词，如 M3 沉头螺丝 或 phone stand"},
        "sources": {
            "type": "string",
            "description": "逗号分隔来源 id（fasteners,history,printables,thingiverse,makerworld），缺省全部",
        },
        "limit": {"type": "integer", "description": "最多返回条数，默认 12"},
    },
    required=("query",),
    mcp=True,
    usage=(
        "前置检查：sources 为逗号分隔 id，缺省搜全部；外部源未配置令牌时返回结构化 notice。\n"
        "禁止行为：不要假装搜索过未配置令牌的源；标准件（kind=fastener）不下载几何，"
        "应改用 lookup_fastener 查尺寸后写进 bom() 宏。"
    ),
    endpoint="GET /api/models/search",
)
def _search_models(arguments: dict, _: RunContext) -> dict:
    wanted = [item.strip() for item in (arguments.get("sources") or "").split(",") if item.strip()] or None
    try:
        return search_module.search_models(
            arguments["query"], sources=wanted, limit=int(arguments.get("limit", 12))
        )
    except Exception as error:
        return _failure("search", f"{type(error).__name__}: {error}")


@command(
    name="generate_bom",
    label="生成 BOM",
    group="print",
    description="从渲染 bomItems 与装配实例生成 BOM 行，分需打印/需采购。",
    params={
        "parts": {"type": "array", "description": "需打印项 [{name, qty}]，来自最近渲染的 bomItems"},
        "purchased": {"type": "array", "description": "需采购项 [{name, qty}]，来自 bom() 宏回显"},
        "includePurchased": {"type": "boolean", "description": "是否包含需采购项，默认 true"},
        "dirty": {"type": "boolean", "description": "源码有未渲染改动时置 true"},
    },
    ai_hidden=("dirty",),
    mcp=True,
    usage=(
        "前置检查：parts / purchased 需要 name 与 qty 字段；零件缺省时取最近一次成功渲染的 bomItems。\n"
        "禁止行为：禁止估算数量——qty 只能来自确定性计算；没有 bom() 回显或实例数据时宁可返回空行。"
    ),
    endpoint="POST /api/bom",
)
def _generate_bom(arguments: dict, ctx: RunContext) -> dict:
    parts = arguments.get("parts") or []
    purchased = arguments.get("purchased") or []
    if not parts and not purchased:
        render = ctx.workspace.get("render") or {}
        if not render.get("ok"):
            return _failure("bom", "还没有成功的渲染结果", "先调用 render_model")
        parts = render.get("bomItems") or []
    return bom_tool.generate_bom(
        parts,
        purchased,
        dirty=bool(arguments.get("dirty", False)),
        include_purchased=bool(arguments.get("includePurchased", True)),
    )


@command(
    name="printer_status",
    label="读取打印机",
    group="read",
    description="读取已配置的打印机状态。没有配置时返回结构化提示，不要编造在线状态。",
    params={"kind": {"type": "string", "enum": ["bambu", "moonraker"]}},
    required=("kind",),
    endpoint="GET /api/printers/{kind}/status",
)
async def _printer_status(arguments: dict, _: RunContext) -> dict:
    kind = arguments["kind"]
    if kind == "bambu":
        return await asyncio.to_thread(bambu_printer.status)
    if kind == "moonraker":
        return await moonraker_printer.moonraker_status()
    return _failure("printer", f"未知打印机：{kind}", "kind 只能是 bambu 或 moonraker")


# --------------------------------------------------------------------------- #
# 不依赖会话的确定性能力（UI 端点直连，其中无副作用的几项同时导出为 MCP 工具）  #
# --------------------------------------------------------------------------- #


@command(
    name="render_source",
    label="渲染源码",
    group="model",
    description="按源码与参数渲染为网格与几何报告；不写会话工作区。",
    params={
        "source": {"type": "string", "description": "建模源码（当前仅 scad）"},
        "params": {"type": "object", "description": "参数名到数值的映射"},
        "withImages": {"type": "boolean", "description": "是否返回三视图 base64，默认 false"},
        "kernel": {"type": "string", "description": "建模内核，缺省 scad"},
    },
    required=("source",),
    ai_visible=False,
    mcp=True,
    mcp_alias="render_model",
    usage=(
        "前置检查：标准件尺寸先用 lookup_fastener 查询；关键尺寸参数化，格式 `name = value; // [min:max]`。\n"
        "禁止行为：一次调用只渲染一个模型；b123d / bpy 内核未实现，不要传。\n"
        "返回的 report 若 manifold=false 或 minWallMm<0.8，必须修改源码后重渲，不要直接交付。"
    ),
    endpoint="POST /api/render",
)
def _render_source(arguments: dict, _: RunContext) -> dict:
    return render_tool.render_model(
        str(arguments.get("kernel", "scad")),
        arguments["source"],
        dict(arguments.get("params") or {}),
        with_images=bool(arguments.get("withImages", False)),
    )


@command(
    name="inspect_mesh",
    label="检查网格",
    group="read",
    description="检查一份三角网格的 manifold、壁厚与体积；网格由调用方给出，不读会话工作区。",
    params={
        "mesh": {
            "type": "object",
            "description": "{positions: xyz 交错的 mm 坐标, indices: 三角形索引}",
        }
    },
    required=("mesh",),
    ai_visible=False,
    mcp=True,
    usage=(
        "前置检查：positions / indices 必须来自 render_model，单位为 mm。\n"
        "禁止行为：不要用检查结果反推 BOM 数量或质量；manifold=false 时不要继续排盘或切片。"
    ),
)
def _inspect_mesh(arguments: dict, _: RunContext) -> dict:
    return mesh_tool.inspect_mesh(dict(arguments["mesh"]))


@command(
    name="extract_params",
    label="解析参数",
    group="read",
    description="从 OpenSCAD 源码解析 // [min:max] 注解参数。",
    params={"source": {"type": "string", "description": "OpenSCAD 源码"}},
    required=("source",),
    ai_visible=False,
    mcp=True,
    usage="禁止行为：不要解析或改写没有范围注解的变量。",
    endpoint="POST /api/params",
)
def _extract_params(arguments: dict, _: RunContext) -> dict:
    try:
        return {"ok": True, "params": params_tool.extract_params(arguments["source"])}
    except Exception as error:
        return _failure("params", f"{type(error).__name__}: {error}")


@command(
    name="fetch_model",
    label="拉取模型文件",
    group="read",
    description="下载并转换搜索到的模型为 GLB（base64）。",
    params={
        "source": {"type": "string"},
        "id": {"type": "string"},
        "kind": {"type": "string"},
    },
    required=("source", "id"),
    ai_visible=False,
    endpoint="POST /api/models/fetch",
)
def _fetch_model(arguments: dict, _: RunContext) -> dict:
    return search_module.fetch_model(
        arguments["source"], arguments["id"], str(arguments.get("kind", "model"))
    )


@command(
    name="save_history",
    label="保存版本",
    group="print",
    description="把当前 OpenSCAD 源码存为历史项目版本，用于在改坏之前留快照。",
    params={"name": {"type": "string"}, "source": {"type": "string"}},
    required=("name", "source"),
    mutating=True,
    endpoint="POST /api/history",
)
def _save_history(arguments: dict, _: RunContext) -> dict:
    safe_name = Path(arguments["name"]).name
    if not safe_name.endswith(".scad"):
        safe_name = f"{Path(safe_name).stem or 'project'}.scad"
    history_dir = search_module.HISTORY_DIR
    history_dir.mkdir(parents=True, exist_ok=True)
    path = history_dir / safe_name
    try:
        path.write_text(arguments["source"], encoding="utf-8")
    except OSError as error:
        return _failure("history", f"{type(error).__name__}: {error}")
    return {"ok": True, "name": safe_name, "path": str(path)}


@command(
    name="export_bom",
    label="导出 BOM",
    group="print",
    description="把 BOM 行导出为 CSV 或 SpreadsheetML。",
    params={
        "format": {"type": "string"},
        "rows": {"type": "array"},
        "title": {"type": "string"},
    },
    required=("rows",),
    ai_visible=False,
    endpoint="POST /api/bom/export",
)
def _export_bom(arguments: dict, _: RunContext) -> dict:
    rows = list(arguments.get("rows") or [])
    title = str(arguments.get("title", "BOM"))
    if arguments.get("format") == "xlsx":
        content = to_spreadsheetml(rows, title=title)
        media = "application/vnd.ms-excel"
        extension = "xls"
    else:
        content = to_csv(rows)
        media = "text/csv"
        extension = "csv"
    filename = f"{Path(title).stem or 'bom'}.{extension}"
    return {
        "ok": True,
        "content": content,
        "mediaType": f"{media}; charset=utf-8",
        "filename": filename,
        "contentDisposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(filename)}",
    }


@command(
    name="plate",
    label="排盘",
    group="print",
    description="按装配实例计算热床排盘布局。",
    params={
        "assembly": {"type": "object"},
        "bedMm": {"type": "number"},
    },
    required=("assembly",),
    ai_visible=False,
    endpoint="POST /api/plate",
)
def _plate(arguments: dict, _: RunContext) -> dict:
    assembly = dict(arguments["assembly"])
    requested = arguments.get("bedMm")
    bed_mm = float(requested) if requested and 100 <= float(requested) <= 500 else None
    items = wire_items(assembly)
    if not items:
        return _failure("plate", "装配中没有可排盘的实例")
    effective_bed = bed_mm or 220.0
    return summarize_plate(items, nest(items, effective_bed), effective_bed)


@command(
    name="slice",
    label="切片",
    group="print",
    description="把装配切片为 G-code 文件。",
    params={
        "assembly": {"type": "object"},
        "partName": {"type": "string"},
        "bedMm": {"type": "number"},
    },
    required=("assembly",),
    mutating=True,
    ai_visible=False,
    endpoint="POST /api/slice",
)
def _slice(arguments: dict, _: RunContext) -> dict:
    assembly = dict(arguments["assembly"])
    requested = arguments.get("bedMm")
    bed_mm = float(requested) if requested and 100 <= float(requested) <= 500 else None
    items = wire_items(assembly)
    if not items:
        return _failure("slice", "装配中没有可切片的实例")
    return slicer_runner.slice_plate(
        items,
        str(assembly.get("id", "assembly")),
        str(arguments.get("partName", "plate")),
        bed_mm=bed_mm,
    )


@command(
    name="slicer_catalog",
    label="切片器目录",
    group="read",
    description="列出可用切片引擎与当前预设选择。改切片设置前先调用它拿可选项。",
    endpoint="GET /api/slicers",
)
def _slicer_catalog(_: dict, ctx: RunContext) -> dict:
    return slicer_registry.catalog_payload()


@command(
    name="slicer_settings",
    label="切片预设",
    group="print",
    description="读取或修改切片引擎/机型/工艺/材料选择与覆盖参数（范围见 slicer_catalog 的 overrideSpecs，别臆造键名）。改之前先用 slicer_catalog 看有哪些可选项。",
    params={
        "engine": {"type": "string", "description": "引擎 id：bambu 或 orca"},
        "machine": {"type": "string", "description": "机型预设名，须来自目录列表"},
        "process": {"type": "string", "description": "工艺预设名"},
        "filament": {"type": "string", "description": "材料预设名"},
        "overrides": {
            "type": "object",
            "description": slicer_params.overrides_description(),
        },
    },
    mutating=True,
    endpoint="PUT /api/slicers/settings",
)
def _slicer_settings(arguments: dict, ctx: RunContext) -> dict:
    patch = {key: value for key, value in arguments.items() if value is not None}
    try:
        snapshot = slicer_registry.update_selection(patch)
    except ValueError as error:
        return {"ok": False, "stage": "settings", "error": str(error)}
    payload = slicer_registry.catalog_payload()
    return {"ok": True, "settings": snapshot, "engines": payload.get("engines", [])}


@command(
    name="printer_action",
    label="打印机指令",
    group="print",
    description="向打印机发送 pause/resume/stop/cancel 等指令。",
    params={
        "kind": {"type": "string"},
        "action": {"type": "string"},
        "remotePath": {"type": "string"},
    },
    required=("kind", "action"),
    mutating=True,
    confirm=True,
    ai_visible=False,
    endpoint="POST /api/printers/{kind}/action/{action}",
)
async def _printer_action(arguments: dict, _: RunContext) -> dict:
    kind = arguments["kind"]
    action = arguments["action"]
    remote_path = arguments.get("remotePath")
    if kind == "bambu":
        return await asyncio.to_thread(bambu_printer.action, action, remote_path)
    if kind == "moonraker":
        return await moonraker_printer.moonraker_action(action, remote_path)
    return _failure("printer", f"未知打印机：{kind}")


@command(
    name="printer_upload",
    label="上传 G-code",
    group="print",
    description="把切片产物上传到打印机。",
    params={
        "kind": {"type": "string"},
        "filename": {"type": "string"},
        "data": {"type": "object"},
    },
    required=("kind", "filename", "data"),
    mutating=True,
    ai_visible=False,
    endpoint="POST /api/printers/{kind}/upload",
)
async def _printer_upload(arguments: dict, _: RunContext) -> dict:
    kind = arguments["kind"]
    filename = arguments["filename"]
    data = arguments["data"]
    if kind == "bambu":
        return await asyncio.to_thread(bambu_printer.upload, filename, data)
    if kind == "moonraker":
        return await moonraker_printer.moonraker_upload(filename, data)
    return _failure("printer", f"未知打印机：{kind}")
