from __future__ import annotations

import numpy as np
import trimesh

from geometry.inspect import report_from_payload, report_from_trimesh


def payload_of(mesh: trimesh.Trimesh) -> dict:
    return {
        "positions": np.asarray(mesh.vertices, dtype=np.float64).reshape(-1).tolist(),
        "indices": np.asarray(mesh.faces, dtype=np.int64).reshape(-1).tolist(),
    }


def test_watertight_cube_is_manifold_and_has_expected_volume():
    mesh = trimesh.creation.box((10, 10, 10))
    report = report_from_payload(**payload_of(mesh))
    assert report["manifold"] is True
    assert report["watertight"] is True
    assert report["windingConsistent"] is True
    assert report["volumeCm3"] == 1.0
    assert report["triangleCount"] == 12
    assert report["minWallMm"] is not None
    assert report["minWallMm"] > 0.8


def test_open_mesh_is_rejected():
    mesh = trimesh.creation.box((10, 10, 10))
    mesh.faces = mesh.faces[:-2]
    report = report_from_trimesh(mesh)
    assert report["manifold"] is False
    assert report["watertight"] is False
    assert report["issues"]
