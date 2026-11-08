from __future__ import annotations

import numpy as np
import trimesh

from geometry import inspect


def repair_payload(positions: list[float], indices: list[int]) -> dict:
    """修复导入网格的常见缺陷：重复顶点、退化/重复面、绕向、法线、小洞。

    返回修复后的网格与修复前后的可打印性报告，供界面展示「修了什么」。
    不做布尔/重网格化，尽量保留原始几何。
    """
    if len(positions) % 3 != 0 or len(indices) % 3 != 0:
        return {
            "ok": False,
            "stage": "repair",
            "error": "positions 或 indices 长度不是 3 的倍数",
            "hint": "检查网格序列化",
        }
    try:
        mesh = trimesh.Trimesh(
            vertices=np.asarray(positions, dtype=np.float64).reshape(-1, 3),
            faces=np.asarray(indices, dtype=np.int64).reshape(-1, 3),
            process=False,
        )
    except Exception as error:
        return {
            "ok": False,
            "stage": "repair",
            "error": f"{type(error).__name__}: {error}",
            "hint": "网格无法解析",
        }
    if len(mesh.faces) == 0:
        return {"ok": False, "stage": "repair", "error": "网格没有三角形", "hint": "文件可能为空"}

    before = inspect.report_from_trimesh(mesh)
    original_faces = int(len(mesh.faces))

    mesh.merge_vertices()
    mesh.update_faces(mesh.nondegenerate_faces())
    mesh.update_faces(mesh.unique_faces())
    trimesh.repair.fix_winding(mesh)
    trimesh.repair.fix_normals(mesh)
    try:
        trimesh.repair.fill_holes(mesh)
    except Exception:
        # 补洞依赖 networkx；个别环境缺失时退化为只修绕向/法线/退化面
        pass
    mesh.remove_unreferenced_vertices()

    after = inspect.report_from_trimesh(mesh)
    return {
        "ok": True,
        "positions": np.asarray(mesh.vertices, dtype=np.float64).reshape(-1).tolist(),
        "indices": np.asarray(mesh.faces, dtype=np.int64).reshape(-1).tolist(),
        "originalTriangleCount": original_faces,
        "triangleCount": int(len(mesh.faces)),
        "before": before,
        "after": after,
    }