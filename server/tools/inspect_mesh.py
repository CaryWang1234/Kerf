from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import trimesh

from geometry import inspect


def inspect_mesh(mesh: dict) -> dict:
    """检查三角网格的可打印性。

    前置检查：
      - mesh 必须包含 positions（xyz 交错）与 indices（三角形索引）
      - 尺寸单位必须是 mm

    禁止行为：
      - 不要用本工具的结果反推 BOM 数量或质量
      - manifold=false 时不要继续排盘或切片
    """
    positions = mesh.get("positions")
    indices = mesh.get("indices")
    if not positions or not indices:
        return {
            "ok": False,
            "stage": "inspect",
            "error": "mesh 缺少 positions 或 indices",
            "hint": "先用 render_model 生成网格",
        }
    if len(positions) % 3 != 0 or len(indices) % 3 != 0:
        return {
            "ok": False,
            "stage": "inspect",
            "error": "positions 或 indices 长度不是 3 的倍数",
            "hint": "检查网格序列化",
        }

    try:
        report = inspect.report_from_payload(positions, indices)
    except Exception as error:
        return {
            "ok": False,
            "stage": "inspect",
            "error": f"{type(error).__name__}: {error}",
            "hint": "检查网格是否退化",
        }
    return {"ok": True, "report": report}


def main() -> int:
    from cli_io import configure_stdio

    configure_stdio()
    parser = argparse.ArgumentParser(description="检查三角网格的 manifold / 壁厚 / 体积")
    parser.add_argument("--stl", help="STL 文件路径")
    parser.add_argument("--mesh-json", help="包含 positions/indices 的 JSON 文件")
    args = parser.parse_args()

    if args.stl:
        mesh = trimesh.load(args.stl, force="mesh")
        if not isinstance(mesh, trimesh.Trimesh):
            print(json.dumps({"ok": False, "stage": "inspect", "error": "STL 不包含单体网格"}, ensure_ascii=False))
            return 1
        payload = {
            "positions": np.asarray(mesh.vertices, dtype=np.float64).reshape(-1).tolist(),
            "indices": np.asarray(mesh.faces, dtype=np.int64).reshape(-1).tolist(),
        }
    elif args.mesh_json:
        payload = json.loads(Path(args.mesh_json).read_text(encoding="utf-8"))
    else:
        payload = json.load(sys.stdin)

    result = inspect_mesh(payload)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
