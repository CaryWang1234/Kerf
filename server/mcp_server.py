"""MCP 服务：工具清单由 bus 派生，不手写第二份。

对外只暴露 `mcp=True` 的命令——不依赖会话工作区、不写状态、可重复调用的确定性能力。
切片、发送打印这类动作留在总线里由 UI 与内部 agent 使用（外部调用方没有会话上下文，
也没有审批门），因此不导出为 MCP 工具。

每个工具的 name / description / JSON schema 都读同一条 Command 的元数据；handler 只做
参数收集与 `bus.run_sync` 转调，因此 bus.py 里那条实现就是三方（UI / AI / MCP）共用的。
"""

from __future__ import annotations

import inspect
from typing import Annotated, Any

from mcp.server.mcpserver import MCPServer
from pydantic import Field

import bus
from app_version import APP_VERSION

JSON_TYPE_TO_PYTHON = {
    "string": str,
    "number": float,
    "integer": int,
    "boolean": bool,
    "object": dict,
    "array": list,
}

server = MCPServer(
    name="kerf",
    version=APP_VERSION,
    instructions=(
        "Kerf 建模工具。所有尺寸单位为 mm，坐标系 Z-up。"
        "标准件尺寸必须用 lookup_fastener 查询；渲染后必须检查 report.manifold 与 report.minWallMm。"
    ),
)


def _signature(spec: bus.Command) -> inspect.Signature:
    """把 Command.params 合成为带类型与字段描述的函数签名。

    MCP SDK 从签名生成 JSON schema，所以参数描述只能靠 Annotated[..., Field(...)] 传下去。
    """
    schema = spec.llm_parameters()
    required = set(schema["required"])
    parameters = []
    for key, prop in schema["properties"].items():
        annotation = Annotated[
            JSON_TYPE_TO_PYTHON.get(str(prop.get("type")), Any),
            Field(description=str(prop.get("description", ""))),
        ]
        parameters.append(
            inspect.Parameter(
                key,
                inspect.Parameter.POSITIONAL_OR_KEYWORD,
                annotation=annotation,
                default=None if key not in required else inspect.Parameter.empty,
            )
        )
    return inspect.Signature(parameters, return_annotation=dict)


def _register(spec: bus.Command) -> None:
    if spec.is_async:
        raise ValueError(f"命令 {spec.name} 是异步的，不能作为 MCP 工具导出")

    def handler(**arguments: Any) -> dict:
        return bus.run_sync(spec.name, {k: v for k, v in arguments.items() if v is not None})

    tool_name = spec.mcp_tool_name()
    handler.__name__ = tool_name
    handler.__qualname__ = tool_name
    handler.__doc__ = spec.mcp_description()
    handler.__signature__ = _signature(spec)
    server.tool(name=tool_name, description=spec.mcp_description())(handler)


for _spec in bus.mcp_commands():
    _register(_spec)


def main() -> None:
    server.run("stdio")


if __name__ == "__main__":
    main()
