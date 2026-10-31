from __future__ import annotations

from mcp.server.mcpserver import MCPServer

from tools import extract_params as extract_params_tool
from tools import inspect_mesh as inspect_mesh_tool
from tools import lookup_fastener as lookup_fastener_tool
from tools import render_model as render_model_tool

server = MCPServer(
    name="kerf",
    version="0.1.0",
    instructions=(
        "Kerf 建模工具。所有尺寸单位为 mm，坐标系 Z-up。"
        "标准件尺寸必须用 lookup_fastener 查询；渲染后必须检查 report.manifold 与 report.minWallMm。"
    ),
)


@server.tool()
def render_model(kernel: str, src: str, params: dict[str, float] | None = None) -> dict:
    """渲染建模源码为 mesh、三视图与几何报告。

    前置检查：
      - 标准件必须通过 lookup_fastener 查询尺寸，禁止凭记忆写螺丝/轴承参数
      - 关键尺寸必须参数化，格式 `name = value; // [min:max]`

    禁止行为：
      - 一次调用只渲染一个模型
      - b123d / bpy 在 P1 未实现，不要传这两个内核

    返回 report 若 manifold=false 或 minWallMm<0.8，必须修改 src 后重渲，不要直接交付。
    """
    return render_model_tool.render_model(kernel, src, params, with_images=True)


@server.tool()
def inspect_mesh(mesh: dict) -> dict:
    """检查三角网格的 manifold、壁厚与体积。

    前置检查：
      - mesh.positions / mesh.indices 必须来自 render_model，单位为 mm

    禁止行为：
      - 不要用检查结果生成 BOM 数量或质量
      - manifold=false 时不要继续切片
    """
    return inspect_mesh_tool.inspect_mesh(mesh)


@server.tool()
def extract_params(src: str) -> dict:
    """从 OpenSCAD 源码解析 `// [min:max]` 参数注解。

    禁止行为：
      - 不要解析或改写没有范围注解的变量
    """
    return {"ok": True, "params": extract_params_tool.extract_params(src)}


@server.tool()
def lookup_fastener(family: str, spec: str) -> dict:
    """查询标准件真实尺寸，禁止凭记忆填写。

    前置检查：
      - spec 使用 M3x8 或 M3 格式
      - P1 仅支持 socket_head_cap（ISO 4762）

    返回带 sources 的尺寸数据；写入源码前必须使用这里的数值。
    """
    return lookup_fastener_tool.lookup_fastener(family, spec)


def main() -> None:
    server.run("stdio")


if __name__ == "__main__":
    main()
