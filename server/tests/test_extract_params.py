from __future__ import annotations

from tools.extract_params import extract_params, rewrite_param

SOURCE = """
$fn = 64;
wallMm = 3;      // [0.8:6]
angleDeg = 45;   // [20:70:5]
hidden = 12;
badRange = 5;    // [10:2]
"""


def test_extracts_annotated_params_only():
    params = extract_params(SOURCE)
    names = [item["name"] for item in params]
    assert names == ["wallMm", "angleDeg"]
    assert params[0]["min"] == 0.8
    assert params[0]["max"] == 6
    assert params[1]["step"] == 5
    assert params[0]["line"] == 3


def test_default_step_is_reasonable():
    params = extract_params("x = 1; // [0:10]\n")
    assert params[0]["step"] == 0.05


def test_rewrite_preserves_comment_and_indent():
    updated = rewrite_param("    wallMm = 3; // [0.8:6]\n", "wallMm", 2.5)
    assert updated == "    wallMm = 2.5; // [0.8:6]\n"


def test_rewrite_missing_param_raises():
    try:
        rewrite_param("a = 1;\n", "b", 2)
    except ValueError as error:
        assert "b" in str(error)
    else:
        raise AssertionError("expected ValueError")
