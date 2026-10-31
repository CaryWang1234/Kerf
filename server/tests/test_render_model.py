from __future__ import annotations

import pytest

from config import find_openscad
from tools.render_model import render_model

CUBE_SOURCE = """
sizeMm = 10; // [5:30]
cube([sizeMm, sizeMm, sizeMm], center = true);
"""

pytestmark = pytest.mark.skipif(find_openscad() is None, reason="OpenSCAD 未安装")


def test_render_cube_with_param_override():
    result = render_model("scad", CUBE_SOURCE, {"sizeMm": 20}, with_images=False)
    assert result["ok"] is True
    assert result["report"]["manifold"] is True
    assert result["report"]["triangleCount"] == 12
    assert result["boundsMm"]["min"] == [-10.0, -10.0, -10.0]
    assert result["boundsMm"]["max"] == [10.0, 10.0, 10.0]
    assert result["report"]["volumeCm3"] == pytest.approx(8.0, rel=1e-6)


def test_render_failure_is_structured():
    result = render_model("scad", "this is not scad;", with_images=False)
    assert result["ok"] is False
    assert result["stage"] == "render"
    assert result["hint"]


def test_unsupported_kernel_is_rejected():
    result = render_model("b123d", "cube(1);", with_images=False)
    assert result["ok"] is False
    assert result["stage"] == "precheck"
