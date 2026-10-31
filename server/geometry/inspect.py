from __future__ import annotations

import numpy as np
import trimesh

MIN_WALL_MM = 0.8
THICKNESS_SAMPLE_COUNT = 1500


def report_from_trimesh(mesh: trimesh.Trimesh) -> dict:
    triangle_count = int(len(mesh.faces))
    issues: list[str] = []

    watertight = bool(mesh.is_watertight)
    winding_consistent = bool(mesh.is_winding_consistent)
    if not watertight:
        issues.append("网格不水密：存在开放边")
    if not winding_consistent:
        issues.append("法线绕向不一致")

    manifold, manifold_status = _manifold_status(mesh)
    if not manifold:
        issues.append(f"manifold 检查失败：{manifold_status}")

    min_wall = _min_wall_mm(mesh)
    if min_wall is not None and min_wall < MIN_WALL_MM:
        issues.append(f"最小壁厚 {min_wall:.2f} mm 小于 {MIN_WALL_MM} mm")

    volume_cm3 = abs(float(mesh.volume)) / 1000.0
    if volume_cm3 <= 0:
        issues.append("体积为 0，模型可能不是闭合实体")

    return {
        "manifold": manifold,
        "manifoldStatus": manifold_status,
        "watertight": watertight,
        "windingConsistent": winding_consistent,
        "minWallMm": min_wall,
        "volumeCm3": round(volume_cm3, 6),
        "triangleCount": triangle_count,
        "issues": issues,
    }


def report_from_payload(positions: list[float], indices: list[int]) -> dict:
    mesh = trimesh.Trimesh(
        vertices=np.asarray(positions, dtype=np.float64).reshape(-1, 3),
        faces=np.asarray(indices, dtype=np.int64).reshape(-1, 3),
        process=True,
    )
    return report_from_trimesh(mesh)


def _manifold_status(mesh: trimesh.Trimesh) -> tuple[bool, str]:
    try:
        import manifold3d

        payload = manifold3d.Mesh(
            vert_properties=np.asarray(mesh.vertices, dtype=np.float32),
            tri_verts=np.asarray(mesh.faces, dtype=np.uint32),
        )
        solid = manifold3d.Manifold(payload)
        status = str(solid.status())
        ok = status.endswith("NoError") and not solid.is_empty()
        return ok, status
    except Exception as error:  # 第三方库失败时退化为非 manifold，并保留原因
        return False, f"{type(error).__name__}: {error}"


def _min_wall_mm(mesh: trimesh.Trimesh) -> float | None:
    if len(mesh.faces) == 0:
        return None
    centers = np.asarray(mesh.triangles_center, dtype=np.float64)
    stride = max(1, len(centers) // THICKNESS_SAMPLE_COUNT)
    samples = centers[::stride][:THICKNESS_SAMPLE_COUNT]
    try:
        values = np.asarray(
            trimesh.proximity.thickness(mesh, samples, method="ray"),
            dtype=np.float64,
        )
    except Exception:
        return None

    finite = values[np.isfinite(values) & (values > 0)]
    if finite.size == 0:
        return None
    # max_sphere 在棱边会被远小于真实壁厚的值污染；ray 沿内法线打到对面，
    # 取 2% 分位消除少量退化采样，得到稳健最小壁厚
    return round(float(np.percentile(finite, 2)), 4)
