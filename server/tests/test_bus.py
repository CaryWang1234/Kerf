from __future__ import annotations

import bus

AI_VISIBLE = {
    "get_workspace",
    "render_model",
    "set_param",
    "set_scad_source",
    "inspect_model",
    "lookup_fastener",
    "search_models",
    "generate_bom",
    "plan_plate",
    "slice_model",
    "send_to_printer",
    "slicer_catalog",
    "slicer_settings",
    "save_history",
    "printer_status",
    "todo_manage",
}

# 对外（MCP）的固定契约：只导出无会话依赖、不写状态的确定性能力。
# render_model 这个名字是 CLAUDE.md §6 定的外部契约，总线内部用 render_source 区分有/无工作区两种实现。
MCP_TOOLS = {
    "render_model",
    "inspect_mesh",
    "extract_params",
    "lookup_fastener",
    "search_models",
    "generate_bom",
}


def test_model_surface_is_derived_from_the_bus():
    """模型看到的工具清单必须由总线派生，不再手写第二份。"""
    names = [spec["function"]["name"] for spec in bus.tool_specs()]
    assert names == [name for name, spec in bus.COMMANDS.items() if spec.ai_visible]
    assert set(names) == AI_VISIBLE
    assert set(bus.tool_meta()) == AI_VISIBLE


def test_approval_gates_are_explicit():
    # 手动模式下需要审批的改写类动作
    assert bus.mutating_tools() == {
        "set_param",
        "set_scad_source",
        "save_history",
        "slicer_settings",
        "send_to_printer",
    }
    # 不可逆动作：无论审批模式都要用户确认（CLAUDE.md §8.5）
    assert bus.confirm_tools() == {"send_to_printer"}


def test_mcp_surface_is_derived_and_pure():
    """MCP 工具清单由总线派生；导出面只允许无副作用的同步命令。"""
    specs = bus.mcp_commands()
    assert {spec.mcp_tool_name() for spec in specs} == MCP_TOOLS
    for spec in specs:
        assert spec.mcp is True
        assert spec.mutating is False, spec.name
        assert spec.confirm is False, spec.name
        assert spec.needs_workspace is False, spec.name
        assert spec.is_async is False, spec.name
    # 参数描述也一并派生：外部 agent 只看得到 schema 里写清楚的东西
    fastener = bus.COMMANDS["lookup_fastener"]
    assert fastener.usage and "禁止" in fastener.usage
    assert "前置检查" in fastener.mcp_description()


def test_every_command_carries_mapping_metadata():
    for name, spec in bus.COMMANDS.items():
        assert spec.label, name
        assert spec.group in {"read", "model", "print", "todo"}, name
        assert set(spec.required) <= set(spec.params), name
        # 每条命令至少被一个入口可达：UI 端点、模型工具或 MCP 工具
        if not spec.ai_visible and not spec.mcp:
            assert spec.endpoint.startswith(("GET ", "POST ", "PUT ")), name
        if spec.mcp:
            assert spec.mcp_tool_name() in MCP_TOOLS, name


def test_catalog_shape():
    row = next(item for item in bus.catalog() if item["name"] == "set_param")
    assert row["label"] == "修改参数"
    assert row["group"] == "model"
    assert row["mutating"] is True
    assert row["confirm"] is False
    assert row["needsWorkspace"] is True
    assert row["aiVisible"] is True
    assert row["mcp"] is False


def test_bind_arguments_coerces_and_validates():
    spec = bus.COMMANDS["set_param"]
    bound, error = bus.bind_arguments(spec, {"name": "a", "value": "2.5"})
    assert error is None
    assert bound == {"name": "a", "value": 2.5}

    bound, error = bus.bind_arguments(spec, {"name": "a"})
    assert bound == {}
    assert "value" in (error or "")

    # 未声明的键被忽略，模型乱传不会漏进 handler
    bound, _ = bus.bind_arguments(bus.COMMANDS["plan_plate"], {"count": "3", "junk": 1})
    assert bound == {"count": 3}


def test_unknown_command_is_structured():
    result = bus.run_sync("no_such_command", {})
    assert result["ok"] is False
    assert result["stage"] == "command"


def test_inspect_mesh_needs_positions_and_indices():
    """MCP 导出的无会话版本：网格由调用方给，缺字段返回结构化错误而不是异常。"""
    assert bus.COMMANDS["inspect_mesh"].needs_workspace is False
    result = bus.run_sync("inspect_mesh", {"mesh": {}})
    assert result["ok"] is False
    assert result["stage"] == "inspect"


def test_bad_arguments_never_reach_the_handler():
    result = bus.run_sync("set_param", {"name": "a", "value": "abc"})
    assert result["ok"] is False
    assert result["stage"] == "args"


def test_workspace_commands_require_a_session():
    result = bus.run_sync("get_workspace", {})
    assert result["ok"] is False
    assert result["stage"] == "context"


def test_sync_workspace_writes_without_rendering():
    """/api/ai/sessions/{id}/workspace 与 AI 工具共用同一条写入路径。"""
    workspace = {"source": "x = 1;\n", "values": {}, "params": []}
    writes: list[dict] = []
    ctx = bus.RunContext(
        session_id="s",
        workspace=workspace,
        persist=lambda: writes.append(dict(workspace)),
    )
    result = bus.run_sync(
        "sync_workspace", {"source": "y = 2; // [0:5]\n", "render": False}, ctx
    )
    assert result["ok"] is True
    assert ctx.changed is True
    assert len(writes) == 1
    assert workspace["params"][0]["name"] == "y"
    assert workspace["values"] == {}


def test_sync_workspace_rejects_oversized_source():
    ctx = bus.RunContext(session_id="s", workspace={"source": "", "values": {}})
    result = bus.run_sync("sync_workspace", {"source": "x" * (bus.MAX_SOURCE_CHARS + 1)}, ctx)
    assert result["ok"] is False
    assert result["stage"] == "source"


def test_generate_bom_falls_back_to_workspace_items():
    ctx = bus.RunContext(
        session_id="s",
        workspace={"render": {"ok": True, "bomItems": [{"name": "主体", "qty": 2}]}},
    )
    result = bus.run_sync("generate_bom", {}, ctx)
    assert result["ok"] is True
    assert {row["name"] for row in result["rows"]} == {"主体"}


def test_generate_bom_without_render_is_refused():
    ctx = bus.RunContext(session_id="s", workspace={"render": None})
    result = bus.run_sync("generate_bom", {}, ctx)
    assert result["ok"] is False
    assert result["stage"] == "bom"


async def test_async_command_goes_through_run():
    """异步命令不能从同步入口调用，否则会在事件循环里拿到协程对象。"""
    assert bus.COMMANDS["printer_status"].is_async
    result = bus.run_sync("printer_status", {"kind": "bambu"})
    assert result["ok"] is False
    assert result["stage"] == "command"


def test_slice_model_needs_a_rendered_mesh():
    ctx = bus.RunContext(session_id="s", workspace={"render": None})
    result = bus.run_sync("slice_model", {}, ctx)
    assert result["ok"] is False
    assert result["stage"] == "slice"


async def test_send_to_printer_requires_a_slice_product():
    ctx = bus.RunContext(session_id="s", workspace={"slice": None})
    result = await bus.run("send_to_printer", {"kind": "bambu"}, ctx)
    assert result["ok"] is False
    assert result["stage"] == "print"
    assert "slice_model" in result["hint"]


async def test_send_to_printer_rejects_missing_gcode_file(tmp_path, monkeypatch):
    monkeypatch.setenv("KERF_GCODE_DIR", str(tmp_path))
    missing = tmp_path / "nope.gcode"
    ctx = bus.RunContext(session_id="s", workspace={"slice": {"ok": True, "gcodePath": str(missing)}})
    result = await bus.run("send_to_printer", {"kind": "bambu"}, ctx)
    assert result["ok"] is False
    assert "不存在" in result["error"]


async def test_send_to_printer_refuses_paths_outside_the_gcode_dir(tmp_path, monkeypatch):
    """gcodePath 是模型能自由填的参数：不加目录约束，一次确认就能外传本机任意文件。"""
    monkeypatch.setenv("KERF_GCODE_DIR", str(tmp_path))
    outside = tmp_path.parent / "secret.gcode"
    outside.write_bytes(b"M104")
    result = await bus.run(
        "send_to_printer", {"kind": "bambu", "gcodePath": str(outside)}, bus.RunContext(session_id="s")
    )
    assert result["ok"] is False
    assert result["stage"] == "print"
    assert "切片产物目录" in result["error"]
    assert outside.read_bytes() == b"M104"


def test_send_to_printer_needs_no_modeling_workspace():
    """打印页切完就能发送：这条命令只依赖 G-code 文件，不依赖会话里的源码。"""
    assert bus.COMMANDS["send_to_printer"].needs_workspace is False
