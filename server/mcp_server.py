from __future__ import annotations

from mcp.server.mcpserver import MCPServer

from tools import extract_params as extract_params_tool
from tools import generate_bom as generate_bom_tool
from tools import inspect_mesh as inspect_mesh_tool
from tools import lookup_fastener as lookup_fastener_tool
from tools import render_model as render_model_tool

import search as search_module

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


@server.tool()
def search_models(query: str, sources: str | None = None, limit: int = 12) -> dict:
    """搜索模型：本地标准件库 / 历史项目 + Printables / Thingiverse / MakerWorld。

    前置检查：
      - sources 为逗号分隔 id，缺省搜全部；外部源未配置令牌时会返回结构化 notice
      - 标准件（kind=fastener）不下载几何，应改用 lookup_fastener 查尺寸后写进 bom() 宏

    禁止行为：
      - 不要假装搜索过未配置令牌的源
    """
    wanted = [s.strip() for s in (sources or "").split(",") if s.strip()] or None
    return search_module.search_models(query, sources=wanted, limit=limit)


@server.tool()
def generate_bom(parts: list[dict], purchased: list[dict], include_purchased: bool = True) -> dict:
    """从渲染 bomItems 与装配实例生成 BOM 行。

    前置检查：
      - parts / purchased 需要 name 与 qty 字段，qty 必须来自确定性计算
      - 模型有未渲染改动时先调用 render_model

    禁止行为：
      - 禁止估算数量；没有 bom() 回显或实例数据时宁可返回空行
    """
    return generate_bom_tool.generate_bom(parts, purchased, include_purchased=include_purchased)


def main() -> None:
    server.run("stdio")


if __name__ == "__main__":
    main()
