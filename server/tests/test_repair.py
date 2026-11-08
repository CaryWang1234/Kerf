from __future__ import annotations

import numpy as np
import trimesh

from geometry.repair import repair_payload


def payload_of(mesh: trimesh.Trimesh) -> dict:
    return {
        "positions": np.asarray(mesh.vertices, dtype=np.float64).reshape(-1).tolist(),
        "indices": np.asarray(mesh.faces, dtype=np.int64).reshape(-1).tolist(),
    }


def test_open_box_is_filled_and_becomes_watertight():
    mesh = trimesh.creation.box((10, 10, 10))
    mesh.faces = mesh.faces[:-2]  # 挖一个四边形洞
    result = repair_payload(**payload_of(mesh))
    assert result["ok"] is True
    assert result["before"]["watertight"] is False
    assert result["after"]["watertight"] is True
    assert result["after"]["manifold"] is True


def test_inverted_normals_are_fixed_outward():
    mesh = trimesh.creation.box((10, 10, 10))
    mesh.invert()
    result = repair_payload(**payload_of(mesh))
    assert result["ok"] is True
    assert result["after"]["volumeCm3"] > 0
    assert result["after"]["windingConsistent"] is True


def test_degenerate_and_duplicate_faces_removed():
    mesh = trimesh.creation.box((10, 10, 10))
    faces = list(mesh.faces)
    faces.append([0, 0, 0])  # 退化面
    faces.append(list(mesh.faces[0]))  # 重复面
    mesh.faces = np.asarray(faces, dtype=np.int64)
    result = repair_payload(**payload_of(mesh))
    assert result["ok"] is True
    assert result["triangleCount"] <= result["originalTriangleCount"]
    assert result["after"]["watertight"] is True


def test_good_cube_unchanged_in_count():
    mesh = trimesh.creation.box((10, 10, 10))
    result = repair_payload(**payload_of(mesh))
    assert result["ok"] is True
    assert result["triangleCount"] == 12
    assert result["after"]["watertight"] is True


def test_bad_lengths_rejected():
    result = repair_payload([0, 0, 0, 1], [0, 1, 2])
    assert result["ok"] is False