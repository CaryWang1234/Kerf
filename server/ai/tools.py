from __future__ import annotations

import asyncio
from typing import Any

from plate import BED_SIZE_MM, KernelError, nest, summarize_plate, wire_items
from printers import bambu as bambu_printer
from printers import moonraker as moonraker_printer
from tools import extract_params as params_tool
from tools import generate_bom as bom_tool
from tools import lookup_fastener as fastener_tool
from tools import render_model as render_tool

import search as search_module

from ai import store

IDENTITY_MAT4 = [
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
]

TOOL_META = {
    "get_workspace": {"label": "读取工作区", "group": "read"},
    "render_model": {"label": "渲染模型", "group": "model"},
    "set_param": {"label": "修改参数", "group": "model"},
    "set_scad_source": {"label": "改写源码", "group": "model"},
    "inspect_model": {"label": "检查可打印性", "group": "read"},
    "lookup_fastener": {"label": "查询标准件", "group": "read"},
    "search_models": {"label": "搜索模型", "group": "read"},
    "generate_bom": {"label": "生成 BOM", "group": "print"},
    "plan_plate": {"label": "一键排盘", "group": "print"},
    "printer_status": {"label": "读取打印机", "group": "read"},
    "todo_manage": {"label": "更新任务清单", "group": "todo"},
}

MUTATING_TOOLS = {"set_param", "set_scad_source"}


def _function(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {
                "type": "object",
                "properties": properties,
                "required": required,
            },
        },
    }


TOOL_SPECS = [
    _function(
        "get_workspace",
        "读取当前工作区的完整 OpenSCAD 源码、参数、当前值、最近一次渲染与排盘摘要。改源码前先调用它。",
        {},
        [],
    ),
    _function(
        "render_model",
        "用当前源码与参数渲染，更新 3D 视图并返回包围盒、三角面数、manifold、最小壁厚与体积。改完源码或参数后必须调用。",
        {},
        [],
    ),
    _function(
        "set_param",
        "修改一个已注解参数（// [min:max]）并自动重渲染。参数超出范围会被夹到合法区间。",
        {
            "name": {"type": "string", "description": "参数名，如 pipeDiaMm"},
            "value": {"type": "number", "description": "目标数值（mm 或其他模型单位）"},
        },
        ["name", "value"],
    ),
    _function(
        "set_scad_source",
        "替换当前 OpenSCAD 源码并自动重渲染。用于结构性修改；只改数值参数时优先用 set_param。",
        {"source": {"type": "string", "description": "完整的新 OpenSCAD 源码"}},
        ["source"],
    ),
    _function(
        "inspect_model",
        "返回最近一次渲染的可打印性报告：manifold、水密、法线、最小壁厚、体积与问题列表。",
        {},
        [],
    ),
    _function(
        "lookup_fastener",
        "查询标准件尺寸。所有螺丝/标准件尺寸必须来自这里，禁止凭记忆写。",
        {
            "family": {"type": "string", "description": "标准件族，当前支持 socket_head_cap"},
            "spec": {"type": "string", "description": "规格，如 M3x8 或 M3"},
        },
        ["family", "spec"],
    ),
    _function(
        "search_models",
        "搜索模型：本地标准件库/历史项目 + Printables/Thingiverse/MakerWorld。外部源未配置令牌会返回 notice，不要假装搜过。",
        {
            "query": {"type": "string", "description": "搜索词，如 M3 沉头螺丝 或 phone stand"},
            "sources": {"type": "string", "description": "逗号分隔来源 id（fasteners,history,printables,thingiverse,makerworld），缺省全部"},
            "limit": {"type": "integer", "description": "最多返回条数，默认 12"},
        },
        ["query"],
    ),
    _function(
        "generate_bom",
        "从渲染 bomItems 与装配实例生成 BOM 行，分需打印/需采购。数量全部来自确定性计算，禁止估算。",
        {
            "parts": {"type": "array", "description": "需打印项 [{name, qty}]，来自最近渲染的 bomItems"},
            "purchased": {"type": "array", "description": "需采购项 [{name, qty}]，来自 bom() 宏回显"},
            "includePurchased": {"type": "boolean", "description": "是否包含需采购项，默认 true"},
        },
        ["parts", "purchased"],
    ),
    _function(
        "plan_plate",
        "把当前零件复制 N 件并在 220×220 热床上按 5mm 间距排盘。返回每件位置与占用尺寸。",
        {
            "count": {"type": "integer", "description": "件数，1-12，默认 8"},
            "material": {"type": "string", "description": "材料分组标识，默认 default"},
        },
        [],
    ),
    _function(
        "printer_status",
        "读取已配置的打印机状态。没有配置时返回结构化提示，不要编造在线状态。",
        {"kind": {"type": "string", "enum": ["bambu", "moonraker"]}},
        ["kind"],
    ),
    _function(
        "todo_manage",
        "维护当前会话的任务清单。init 重置，add 追加，update 改状态，remove 删除，clear 清空。",
        {
            "action": {
                "type": "string",
                "enum": ["init", "add", "update", "remove", "clear"],
            },
            "items": {
                "type": "array",
                "description": "init/add: [{content}]；update: [{id,status}]；remove: [{id}]",
                "items": {"type": "object"},
            },
        },
        ["action"],
    ),
]


def _size(bounds: dict | None) -> list[float] | None:
    if not bounds:
        return None
    low = bounds.get("min")
    high = bounds.get("max")
    if not low or not high:
        return None
    return [round(float(high[index]) - float(low[index]), 2) for index in range(3)]


class ToolRunner:
    def __init__(self, session_id: str, workspace: dict) -> None:
        self.session_id = session_id
        self.workspace = workspace
        self.changed = False
        self.todos_changed = False

    def _persist(self) -> None:
        store.save_workspace(self.session_id, self.workspace)

    def _apply_render(self, source: str, values: dict[str, float]) -> dict:
        result = render_tool.render_model("scad", source, values, with_images=False)
        self.workspace["source"] = source
        self.workspace["params"] = params_tool.extract_params(source)
        self.workspace["values"] = values
        self.changed = True
        if not result.get("ok"):
            self.workspace["render"] = {
                "ok": False,
                "stage": result.get("stage", "render"),
                "error": result.get("error", "渲染失败"),
                "hint": result.get("hint", ""),
                "stderrTail": result.get("stderrTail", ""),
            }
            self._persist()
            return {
                "ok": False,
                "stage": result.get("stage", "render"),
                "error": result.get("error", "渲染失败"),
                "hint": result.get("hint", ""),
                "stderrTail": result.get("stderrTail", ""),
            }

        store.save_mesh(
            self.session_id,
            result["mesh"]["positions"],
            result["mesh"]["indices"],
        )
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
        self.workspace["render"] = {"ok": True, **summary}
        self.workspace["meshVersion"] = int(self.workspace.get("meshVersion", 0)) + 1
        self.workspace["plate"] = None
        self._persist()
        return {"ok": True, "render": summary, "values": values}

    def get_workspace(self) -> dict:
        return {
            "ok": True,
            "modelName": self.workspace.get("modelName"),
            "source": self.workspace.get("source", ""),
            "params": self.workspace.get("params", []),
            "values": self.workspace.get("values", {}),
            "render": self.workspace.get("render"),
            "plate": self.workspace.get("plate"),
            "meshVersion": self.workspace.get("meshVersion", 0),
        }

    def render_model(self) -> dict:
        source = str(self.workspace.get("source", ""))
        values = {
            str(key): float(value)
            for key, value in (self.workspace.get("values") or {}).items()
        }
        return self._apply_render(source, values)

    def set_param(self, name: str, value: float) -> dict:
        definitions = {
            item["name"]: item for item in params_tool.extract_params(self.workspace.get("source", ""))
        }
        definition = definitions.get(name)
        if definition is None:
            return {
                "ok": False,
                "stage": "params",
                "error": f"参数不存在：{name}",
                "hint": "先调用 get_workspace 查看可用参数名",
            }
        low = float(definition["min"])
        high = float(definition["max"])
        clamped = max(low, min(high, float(value)))
        try:
            source = params_tool.rewrite_param(self.workspace.get("source", ""), name, clamped)
        except ValueError as error:
            return {"ok": False, "stage": "params", "error": str(error), "hint": ""}
        values = dict(self.workspace.get("values") or {})
        values[name] = clamped
        result = self._apply_render(source, values)
        if result.get("ok"):
            result["note"] = (
                f"{name} 已设为 {clamped:g} mm"
                + ("" if clamped == float(value) else f"（请求值 {value:g} 超出范围，已夹紧）")
            )
        return result

    def set_scad_source(self, source: str) -> dict:
        if not isinstance(source, str) or not source.strip():
            return {"ok": False, "stage": "source", "error": "源码为空"}
        if len(source) > 200_000:
            return {"ok": False, "stage": "source", "error": "源码超过 200000 字符"}
        definitions = params_tool.extract_params(source)
        values = {item["name"]: float(item["value"]) for item in definitions}
        return self._apply_render(source, values)

    def inspect_model(self) -> dict:
        render = self.workspace.get("render")
        if not render:
            return {
                "ok": False,
                "stage": "inspect",
                "error": "还没有渲染结果",
                "hint": "先调用 render_model",
            }
        if not render.get("ok"):
            return {
                "ok": False,
                "stage": "inspect",
                "error": render.get("error", "最近一次渲染失败"),
                "hint": render.get("hint", ""),
            }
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

    def plan_plate(self, count: int = 8, material: str = "default") -> dict:
        render = self.workspace.get("render")
        if not render or not render.get("ok"):
            return {
                "ok": False,
                "stage": "plate",
                "error": "还没有可用于排盘的网格",
                "hint": "先调用 render_model",
            }
        mesh = store.load_mesh(self.session_id)
        if mesh is None:
            return {"ok": False, "stage": "plate", "error": "网格文件缺失", "hint": "重新渲染"}
        try:
            copies = max(1, min(12, int(count)))
        except (TypeError, ValueError):
            copies = 8
        part_id = "part-1"
        assembly = {
            "id": self.session_id,
            "name": self.workspace.get("modelName", "part"),
            "units": "mm",
            "up": "Z",
            "parts": [
                {
                    "id": part_id,
                    "name": self.workspace.get("modelName", "part"),
                    "material": {"id": material or "default"},
                    "canonicalMesh": mesh,
                }
            ],
            "instances": [
                {
                    "id": "plate-instance",
                    "partId": part_id,
                    "transform": IDENTITY_MAT4,
                    "qty": copies,
                }
            ],
        }
        try:
            items = wire_items(assembly)
            summary = summarize_plate(items, nest(items))
        except KernelError as error:
            return {
                "ok": False,
                "stage": error.stage,
                "error": error.message,
                "hint": error.hint,
            }
        summary["bedMm"] = BED_SIZE_MM
        self.workspace["plate"] = summary
        self.changed = True
        self._persist()
        return {
            "ok": True,
            "plate": summary,
            "note": f"{summary['count']} 件已排入 {BED_SIZE_MM:g}×{BED_SIZE_MM:g} 热床",
        }

    async def printer_status(self, kind: str) -> dict:
        if kind == "bambu":
            return await asyncio.to_thread(bambu_printer.status)
        if kind == "moonraker":
            return await moonraker_printer.moonraker_status()
        return {
            "ok": False,
            "stage": "printer",
            "error": f"未知打印机：{kind}",
            "hint": "kind 只能是 bambu 或 moonraker",
        }

    def search_models(self, query: str, sources: str | None = None, limit: int = 12) -> dict:
        wanted = [s.strip() for s in (sources or "").split(",") if s.strip()] or None
        try:
            return search_module.search_models(query, sources=wanted, limit=limit)
        except Exception as error:
            return {"ok": False, "stage": "search", "error": f"{type(error).__name__}: {error}", "hint": ""}

    def generate_bom(self, parts: list[dict] | None = None, purchased: list[dict] | None = None) -> dict:
        render = self.workspace.get("render")
        if not render or not render.get("ok"):
            return {
                "ok": False,
                "stage": "bom",
                "error": "还没有成功的渲染结果",
                "hint": "先调用 render_model",
            }
        if not parts and not purchased:
            parts = render.get("bomItems") or []
            purchased = []
        return bom_tool.generate_bom(parts or [], purchased or [])

    def todo_manage(self, action: str, items: list[dict] | None = None) -> dict:
        items = items or []
        if action == "init":
            todos = store.set_todos(self.session_id, [str(item.get("content", "")) for item in items])
        elif action == "add":
            todos = store.add_todos(self.session_id, [str(item.get("content", "")) for item in items])
        elif action == "update":
            todos = store.update_todos(self.session_id, items)
        elif action == "remove":
            todos = store.remove_todos(self.session_id, [str(item.get("id", "")) for item in items])
        elif action == "clear":
            todos = store.clear_todos(self.session_id)
        else:
            return {"ok": False, "stage": "todo", "error": f"不支持的动作：{action}"}
        self.todos_changed = True
        return {"ok": True, "todos": todos}

    async def execute(self, name: str, arguments: dict[str, Any]) -> dict:
        try:
            if name == "printer_status":
                return await self.printer_status(str(arguments.get("kind", "")))
            return await asyncio.to_thread(self._dispatch_sync, name, arguments)
        except Exception as error:
            return {
                "ok": False,
                "stage": "tool",
                "error": f"{type(error).__name__}: {error}",
                "hint": "",
            }

    def _dispatch_sync(self, name: str, arguments: dict[str, Any]) -> dict:
        if name == "get_workspace":
            return self.get_workspace()
        if name == "render_model":
            return self.render_model()
        if name == "set_param":
            return self.set_param(str(arguments.get("name", "")), float(arguments.get("value", 0)))
        if name == "set_scad_source":
            return self.set_scad_source(str(arguments.get("source", "")))
        if name == "inspect_model":
            return self.inspect_model()
        if name == "lookup_fastener":
            return fastener_tool.lookup_fastener(
                str(arguments.get("family", "socket_head_cap")),
                str(arguments.get("spec", "")),
            )
        if name == "search_models":
            return self.search_models(
                str(arguments.get("query", "")),
                str(arguments.get("sources", "")) or None,
                int(arguments.get("limit", 12)),
            )
        if name == "generate_bom":
            return self.generate_bom(
                arguments.get("parts"),
                arguments.get("purchased"),
            )
        if name == "plan_plate":
            return self.plan_plate(int(arguments.get("count", 8)), str(arguments.get("material", "default")))
        if name == "todo_manage":
            return self.todo_manage(str(arguments.get("action", "")), arguments.get("items"))
        return {"ok": False, "stage": "tool", "error": f"未知工具：{name}"}
