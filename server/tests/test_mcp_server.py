from __future__ import annotations

import asyncio

import mcp_server


def test_mcp_server_exposes_four_tools():
    tools = asyncio.run(mcp_server.server.list_tools())
    assert {tool.name for tool in tools} == {
        "render_model",
        "inspect_mesh",
        "extract_params",
        "lookup_fastener",
    }
