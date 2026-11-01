from __future__ import annotations

import asyncio

import bus
import mcp_server


def tool_map():
    tools = asyncio.run(mcp_server.server.list_tools())
    return {tool.name: tool for tool in tools}


def test_mcp_tools_are_exactly_the_derived_surface():
    """工具清单来自总线标记，不再是 mcp_server.py 里手写的六个函数。"""
    assert set(tool_map()) == {spec.mcp_tool_name() for spec in bus.mcp_commands()}
    assert set(tool_map()) == {
        "render_model",  # 总线命令 render_source 的对外别名（CLAUDE.md §6 契约）
        "inspect_mesh",
        "extract_params",
        "lookup_fastener",
        "search_models",
        "generate_bom",
    }


def test_schema_and_description_come_from_the_command():
    tool = tool_map()["render_model"]
    assert "前置检查" in tool.description
    assert "禁止行为" in tool.description
    schema = tool.input_schema
    assert schema["required"] == ["source"]
    assert set(schema["properties"]) == {"source", "params", "withImages", "kernel"}
    assert schema["properties"]["withImages"]["description"]

    # 内部参数不外泄：ai_hidden 的键在两种模型入口里都看不到
    assert "dirty" not in tool_map()["generate_bom"].input_schema["properties"]


def test_mcp_call_runs_the_same_bus_handler():
    result = asyncio.run(
        mcp_server.server.call_tool("lookup_fastener", {"family": "socket_head_cap", "spec": "M3x8"})
    )
    assert result.is_error is False
    payload = result.content[0].text
    assert "ISO 4762" in payload


def test_mcp_call_reports_bus_failures_as_data():
    """参数齐全但内容不对时返回结构化错误，不抛异常给 MCP 客户端。"""
    result = asyncio.run(mcp_server.server.call_tool("inspect_mesh", {"mesh": {}}))
    assert result.is_error is False
    assert '"stage": "inspect"' in result.content[0].text
