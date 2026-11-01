"""AI 工具适配层：把会话工作区绑定到动作总线上。

真正的实现全部在 bus.py——UI 端点、MCP 工具与模型工具走的是同一份代码。
这里只保留两件事：会话上下文注入，以及给 agent/测试用的方法签名（打桩位）。
"""

from __future__ import annotations

import asyncio
from typing import Any

import bus
from ai import store

# 模型可见清单、卡片元数据与审批门控全部由总线派生，不再各维护一份。
TOOL_META = bus.tool_meta()
TOOL_SPECS = bus.tool_specs()
MUTATING_TOOLS = bus.mutating_tools()
CONFIRM_TOOLS = bus.confirm_tools()

# 同步执行的工具；要等网络的单独走异步。
SYNC_TOOLS = (
    "get_workspace",
    "render_model",
    "set_param",
    "set_scad_source",
    "inspect_model",
    "plan_plate",
    "slice_model",
    "todo_manage",
    "lookup_fastener",
    "search_models",
    "generate_bom",
    "save_history",
    "slicer_catalog",
    "slicer_settings",
)
ASYNC_TOOLS = ("printer_status", "send_to_printer")


def _apply_todos(session_id: str, action: str, items: list[dict]) -> list[dict]:
    contents = [str(item.get("content", "")) for item in items]
    if action == "init":
        return store.set_todos(session_id, contents)
    if action == "add":
        return store.add_todos(session_id, contents)
    if action == "update":
        return store.update_todos(session_id, items)
    if action == "remove":
        return store.remove_todos(session_id, [str(item.get("id", "")) for item in items])
    return store.clear_todos(session_id)


class ToolRunner:
    def __init__(self, session_id: str, workspace: dict) -> None:
        self.session_id = session_id
        self.workspace = workspace
        self.changed = False
        self.todos_changed = False

    def context(self) -> bus.RunContext:
        return bus.RunContext(
            session_id=self.session_id,
            workspace=self.workspace,
            persist=lambda: store.save_workspace(self.session_id, self.workspace),
            save_mesh=lambda positions, indices: store.save_mesh(
                self.session_id, positions, indices
            ),
            load_mesh=lambda: store.load_mesh(self.session_id),
            apply_todos=lambda action, items: _apply_todos(self.session_id, action, items),
        )

    def _call(self, name: str, arguments: dict) -> dict:
        ctx = self.context()
        result = bus.run_sync(name, arguments, ctx)
        # 总线 handler 在 ctx 上打脏标记，回写到 runner 供 agent 决定是否推事件
        self.changed = self.changed or ctx.changed
        self.todos_changed = self.todos_changed or ctx.todos_changed
        return result

    # ---- 模型可见工具 ---- #

    def get_workspace(self) -> dict:
        return self._call("get_workspace", {})

    def render_model(self) -> dict:
        return self._call("render_model", {})

    def set_param(self, name: str, value: float) -> dict:
        return self._call("set_param", {"name": name, "value": value})

    def set_scad_source(self, source: str) -> dict:
        return self._call("set_scad_source", {"source": source})

    def inspect_model(self) -> dict:
        return self._call("inspect_model", {})

    def plan_plate(self, count: int = 8, material: str = "default") -> dict:
        return self._call("plan_plate", {"count": count, "material": material})

    def slice_model(self, count: int = 1, partName: str | None = None) -> dict:  # noqa: N803
        return self._call("slice_model", {"count": count, "partName": partName})

    def slicer_catalog(self) -> dict:
        return self._call("slicer_catalog", {})

    def slicer_settings(
        self,
        engine: str | None = None,
        machine: str | None = None,
        process: str | None = None,
        filament: str | None = None,
        overrides: dict | None = None,
    ) -> dict:
        return self._call(
            "slicer_settings",
            {
                "engine": engine,
                "machine": machine,
                "process": process,
                "filament": filament,
                "overrides": overrides,
            },
        )

    def save_history(self, name: str, source: str) -> dict:
        return self._call("save_history", {"name": name, "source": source})

    def todo_manage(self, action: str, items: list[dict] | None = None) -> dict:
        return self._call("todo_manage", {"action": action, "items": items or []})

    def lookup_fastener(self, family: str, spec: str) -> dict:
        return self._call("lookup_fastener", {"family": family, "spec": spec})

    def search_models(self, query: str, sources: str | None = None, limit: int = 12) -> dict:
        return self._call("search_models", {"query": query, "sources": sources, "limit": limit})

    def generate_bom(
        self,
        parts: list[dict] | None = None,
        purchased: list[dict] | None = None,
        includePurchased: bool = True,  # noqa: N803 —— 与模型侧参数名保持一致
        dirty: bool = False,
    ) -> dict:
        return self._call(
            "generate_bom",
            {
                "parts": parts,
                "purchased": purchased,
                "includePurchased": includePurchased,
                "dirty": dirty,
            },
        )

    async def printer_status(self, kind: str) -> dict:
        return await bus.run("printer_status", {"kind": kind}, self.context())

    async def send_to_printer(  # noqa: N803
        self, kind: str, gcodePath: str | None = None
    ) -> dict:
        ctx = self.context()
        result = await bus.run(
            "send_to_printer", {"kind": kind, "gcodePath": gcodePath}, ctx
        )
        self.changed = self.changed or ctx.changed
        return result

    # ---- 分发 ---- #

    async def execute(self, name: str, arguments: dict[str, Any]) -> dict:
        try:
            if name in ASYNC_TOOLS:
                if name not in bus.COMMANDS:
                    return {"ok": False, "stage": "command", "error": f"未知工具：{name}"}
                bound, error = bus.bind_arguments(bus.COMMANDS[name], arguments)
                if error:
                    return {"ok": False, "stage": "args", "error": error}
                return await getattr(self, name)(**bound)
            return await asyncio.to_thread(self._dispatch_sync, name, arguments)
        except Exception as error:
            return {
                "ok": False,
                "stage": "tool",
                "error": f"{type(error).__name__}: {error}",
                "hint": "",
            }

    def _dispatch_sync(self, name: str, arguments: dict[str, Any]) -> dict:
        if name not in SYNC_TOOLS:
            return {"ok": False, "stage": "command", "error": f"未知工具：{name}"}
        bound, error = bus.bind_arguments(bus.COMMANDS[name], arguments)
        if error:
            return {"ok": False, "stage": "args", "error": error}
        return getattr(self, name)(**bound)
