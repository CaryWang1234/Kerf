from __future__ import annotations

import json

import pytest

from slicers import params
from slicers import registry
from slicers.runner import _process_with_overrides

ALL_SET = {
    "layerHeightMm": 0.24,
    "infillPct": 15,
    "support": True,
    "wallLoops": 4,
    "firstLayerHeightMm": 0.28,
    "topShellLayers": 6,
    "bottomShellLayers": 5,
    "supportThresholdAngle": 30,
    "supportStyle": "tree_slim",
    "brimWidthMm": 8,
}


def test_closed_list_is_bounded_and_wellformed():
    """§6.6：封闭清单 ≤12 项、界面常驻 4 项、每项都得有已核实引擎。"""
    assert len(params.PARAMS) <= 12
    assert len({item.key for item in params.PARAMS}) == len(params.PARAMS)
    assert sum(1 for item in params.PARAMS if item.primary) == 4
    for item in params.PARAMS:
        assert item.label and item.keys
        assert item.verified, item.key
        assert set(item.verified) <= set(item.keys), item.key
        assert item.kind in {"number", "bool", "enum"}, item.key
        if item.kind == "number":
            assert item.minimum is not None and item.maximum is not None, item.key
        if item.kind == "enum":
            assert item.options, item.key


def test_defaults_and_specs_come_from_the_same_table():
    assert list(registry.DEFAULT_OVERRIDES) == [item.key for item in params.PARAMS]
    assert registry.normalize_overrides(None) == dict(registry.DEFAULT_OVERRIDES)
    spec_keys = [item["key"] for item in params.specs("bambu")]
    assert spec_keys == list(registry.DEFAULT_OVERRIDES)


@pytest.mark.parametrize(
    ("raw", "message"),
    [
        ({"layerHeightMm": 1.5}, "层高需在 0.04–1.0 mm 之间"),
        ({"layerHeightMm": "abc"}, "层高需在 0.04–1.0 mm 之间"),
        ({"infillPct": 120}, "填充需在 0–100% 之间"),
        ({"wallLoops": 2.5}, "壁数必须是整数"),
        ({"brimWidthMm": -1}, "Brim 宽度需在 0–30 mm 之间"),
        ({"supportStyle": "spiral"}, "支撑样式只能是 default / tree_slim"),
        ({"support": "maybe"}, "支撑必须是布尔值"),
    ],
)
def test_out_of_range_is_rejected_not_clamped(raw: dict, message: str):
    """越界就拒，且文案由表生成：前端不许再手抄一份数字。"""
    with pytest.raises(ValueError) as error:
        registry.normalize_overrides(raw)
    assert message in str(error.value)


def test_strings_are_coerced_and_unknown_keys_ignored():
    result = registry.normalize_overrides(
        {"layerHeightMm": "0.2", "support": "1", "travelSpeed": 300, "infillPct": ""}
    )
    assert result["layerHeightMm"] == 0.2
    assert result["support"] is True
    assert result["infillPct"] is None
    assert "travelSpeed" not in result, "速度族是 per-role 数组，永远不进覆盖机制"


def test_unverified_engine_keys_are_dropped_not_guessed():
    ini, applied, dropped = params.apply(ALL_SET, "orca")
    assert set(applied) == {"layerHeightMm", "infillPct", "support"}
    assert len(dropped) == len(params.PARAMS) - 3
    assert ini == {"layer_height": "0.24", "sparse_infill_density": "15%", "enable_support": "1"}

    ini, applied, dropped = params.apply(ALL_SET, "bambu")
    assert dropped == [] and len(applied) == len(params.PARAMS)
    assert ini["initial_layer_print_height"] == "0.28"
    assert ini["wall_loops"] == "4"
    assert ini["top_shell_layers"] == "6"
    assert ini["bottom_shell_layers"] == "5"
    assert ini["support_threshold_angle"] == "30"
    assert ini["support_style"] == "tree_slim"
    assert ini["brim_width"] == "8"


def test_nothing_is_written_when_the_engine_is_not_verified():
    ini, applied, dropped = params.apply({"wallLoops": 3}, "orca")
    assert ini == {} and applied == [] and dropped == ["wallLoops"]


def test_tool_description_lists_only_what_the_engine_accepts():
    text = params.overrides_description()
    for item in params.PARAMS:
        assert item.key in text
    assert "壁数" in text
    orca_text = params.overrides_description("orca")
    assert "wallLoops" not in orca_text
    assert "layerHeightMm" in orca_text


def test_override_copy_reports_applied_and_dropped(tmp_path):
    process = tmp_path / "process.json"
    process.write_text(
        json.dumps({"name": "0.20mm Standard", "inherits": "base", "type": "process"}),
        encoding="utf-8",
    )
    target, applied, dropped = _process_with_overrides(
        process,
        registry.normalize_overrides(ALL_SET),
        tmp_path,
        "bambu",
    )
    assert target != process, "必须改副本，不能碰用户预设"
    data = json.loads(target.read_text(encoding="utf-8"))
    assert data["inherits"] == "base", "继承链要保住"
    assert data["layer_height"] == "0.24"
    assert data["wall_loops"] == "4"
    assert len(applied) == len(params.PARAMS) and dropped == []

    _, applied, dropped = _process_with_overrides(
        process, registry.normalize_overrides(ALL_SET), tmp_path, "orca"
    )
    assert set(applied) == {"layerHeightMm", "infillPct", "support"}
    assert "wallLoops" in dropped
