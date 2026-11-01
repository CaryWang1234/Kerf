from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

import pytest

from slicers import registry, runner

MACHINE_BASE = {
    "name": "fdm_machine_common",
    "type": "machine",
    "instantiation": "false",
    "printable_area": ["0x0", "220x0", "220x220", "0x220"],
    "default_print_profile": "0.20mm Standard @BBL DEMO",
    "default_filament_profile": ["Bambu PLA Basic @BBL DEMO 0.4 nozzle"],
}

MACHINE_DEMO = {
    "name": "Demo Printer 0.4 nozzle",
    "type": "machine",
    "instantiation": "true",
    "inherits": "fdm_machine_common",
    "printer_model": "Demo Printer",
    "nozzle_diameter": ["0.4"],
}

MACHINE_OTHER = {
    "name": "Other Printer 0.4 nozzle",
    "type": "machine",
    "instantiation": "true",
    "inherits": "fdm_machine_common",
    "printer_model": "Other Printer",
    "nozzle_diameter": ["0.4"],
}

PROCESS_BASE = {
    "name": "fdm_process_common",
    "type": "process",
    "instantiation": "false",
    "layer_height": "0.2",
}

PROCESS_DEMO = {
    "name": "0.20mm Standard @BBL DEMO",
    "type": "process",
    "instantiation": "true",
    "inherits": "fdm_process_common",
}

PROCESS_OTHER = {
    "name": "0.20mm Standard @BBL OTHER",
    "type": "process",
    "instantiation": "true",
    "inherits": "fdm_process_common",
}

FILAMENT_BASE = {
    "name": "fdm_filament_pla",
    "type": "filament",
    "instantiation": "false",
    "filament_type": ["PLA"],
}

FILAMENT_DEMO = {
    "name": "Bambu PLA Basic @BBL DEMO 0.4 nozzle",
    "type": "filament",
    "instantiation": "true",
    "inherits": "fdm_filament_pla",
}

FILAMENT_OTHER = {
    "name": "Bambu PETG @BBL OTHER 0.4 nozzle",
    "type": "filament",
    "instantiation": "true",
    "inherits": "fdm_filament_pla",
}


def write_json(path: Path, payload: dict) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path


@pytest.fixture()
def profile_root(tmp_path, monkeypatch):
    root = tmp_path / "profiles"
    user = root / "user" / "1"
    write_json(root / "machine" / "fdm_machine_common.json", MACHINE_BASE)
    machine_demo = write_json(root / "machine" / "Demo Printer 0.4 nozzle.json", MACHINE_DEMO)
    write_json(root / "machine" / "Other Printer 0.4 nozzle.json", MACHINE_OTHER)
    write_json(root / "process" / "fdm_process_common.json", PROCESS_BASE)
    write_json(root / "process" / "0.20mm Standard @BBL DEMO.json", PROCESS_DEMO)
    write_json(root / "process" / "0.20mm Standard @BBL OTHER.json", PROCESS_OTHER)
    write_json(root / "filament" / "fdm_filament_pla.json", FILAMENT_BASE)
    filament_demo = write_json(
        root / "filament" / "Bambu PLA Basic @BBL DEMO 0.4 nozzle.json", FILAMENT_DEMO
    )
    write_json(root / "filament" / "Bambu PETG @BBL OTHER 0.4 nozzle.json", FILAMENT_OTHER)
    write_json(
        user / "process" / "0.20mm DEMO 高质量.json",
        {"name": "0.20mm DEMO 高质量", "process": {}},
    )

    engine = registry.Engine(
        "bambu",
        "Bambu Studio",
        (sys.executable, str(tmp_path / "fake_bambu.py")),
        (user, root),
    )
    monkeypatch.setattr(registry, "discover_engines", lambda: [engine])
    monkeypatch.setattr(registry, "SETTINGS_PATH", tmp_path / "slicer_settings.json")
    monkeypatch.setattr(runner.registry, "discover_engines", lambda: [engine])
    monkeypatch.setenv("KERF_GCODE_DIR", str(tmp_path / "gcode"))
    return {"root": root, "machine": machine_demo, "filament": filament_demo, "engine": engine}


def test_catalog_uses_inherited_bed_and_filters_other_family(profile_root):
    payload = registry.catalog_payload()
    settings = payload["settings"]

    assert [engine["id"] for engine in payload["engines"]] == ["bambu"]
    assert settings["engine"] == "bambu"
    assert settings["machine"]["name"] == "Demo Printer 0.4 nozzle"
    assert settings["bedMm"] == [220.0, 220.0]
    assert settings["process"]["name"] == "0.20mm Standard @BBL DEMO"
    assert settings["filament"]["name"] == "Bambu PLA Basic @BBL DEMO 0.4 nozzle"
    process_names = {item["name"] for item in settings["processOptions"]}
    filament_names = {item["name"] for item in settings["filamentOptions"]}
    assert "0.20mm Standard @BBL OTHER" not in process_names
    assert "0.20mm DEMO 高质量" in process_names
    assert all("OTHER" not in name for name in filament_names)


def test_selection_persists_overrides_and_rejects_paths(profile_root):
    machine = profile_root["machine"]
    snapshot = registry.update_selection(
        {
            "engine": "bambu",
            "machine": str(machine),
            "process": "",
            "filament": "",
            "overrides": {"layerHeightMm": 0.28, "infillPct": 15, "support": True},
        }
    )

    assert snapshot["ready"] is True
    overrides = snapshot["overrides"]
    assert overrides["layerHeightMm"] == 0.28
    assert overrides["infillPct"] == 15.0
    assert overrides["support"] is True
    # 清单是封闭的：表里其余参数保持"跟随预设"，前端靠 overrideSpecs 渲染，不再手抄
    assert set(overrides) == set(registry.DEFAULT_OVERRIDES)
    specs = snapshot["overrideSpecs"]
    assert [item["key"] for item in specs] == list(registry.DEFAULT_OVERRIDES)
    assert all(item["applies"] for item in specs), "bambu 已核实全部键"

    stored = registry.read_settings()
    assert stored["selections"]["bambu"]["machine"] == str(machine)
    assert stored["overrides"]["support"] is True

    with pytest.raises(ValueError):
        registry.update_selection({"engine": "bambu", "machine": "C:/not/a/profile.json"})


def test_bambu_slice_extracts_gcode_and_print_time(profile_root, tmp_path):
    fake = profile_root["engine"].command[1]
    Path(fake).write_text(
        "import json, pathlib, sys, zipfile\n"
        "args = sys.argv\n"
        "out = pathlib.Path(args[args.index('--export-3mf') + 1])\n"
        "with zipfile.ZipFile(out, 'w') as archive:\n"
        "    archive.writestr('Metadata/plate_1.gcode', '; model printing time: 5m 0s\\nG28\\n')\n"
        "(pathlib.Path.cwd() / 'result.json').write_text(json.dumps({'return_code': 0, 'error_string': 'Success.'}))\n",
        encoding="utf-8",
    )
    registry.update_selection(
        {
            "engine": "bambu",
            "machine": str(profile_root["machine"]),
            "process": "",
            "filament": str(profile_root["filament"]),
        }
    )

    from plate import PlateItem

    item = PlateItem(
        instance_id="i1",
        part_id="p1",
        name="cube",
        material_id="pla",
        positions=[0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10],
        indices=[0, 1, 2, 0, 1, 3, 1, 2, 3, 0, 2, 3],
        width_mm=10,
        depth_mm=10,
        height_mm=10,
        min_x_mm=0,
        min_y_mm=0,
        min_z_mm=0,
    )
    result = runner.slice_plate([item], "demo", "plate")

    assert result["ok"] is True
    assert result["engine"] == "bambu"
    assert result["printTime"] == "5m 0s"
    data = Path(result["gcodePath"]).read_bytes()
    assert data.endswith(b"G28\n")
    assert not data.startswith(b"PK")


def test_bambu_slice_surfaces_result_error(profile_root):
    fake = profile_root["engine"].command[1]
    Path(fake).write_text(
        "import json, pathlib\n"
        "(pathlib.Path.cwd() / 'result.json').write_text(json.dumps({'return_code': -1, 'error_string': 'nothing to slice'}))\n",
        encoding="utf-8",
    )
    registry.update_selection(
        {
            "engine": "bambu",
            "machine": str(profile_root["machine"]),
            "process": "",
            "filament": str(profile_root["filament"]),
        }
    )
    from plate import PlateItem

    item = PlateItem(
        instance_id="i1",
        part_id="p1",
        name="cube",
        material_id="pla",
        positions=[0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10],
        indices=[0, 1, 2, 0, 1, 3, 1, 2, 3, 0, 2, 3],
        width_mm=10,
        depth_mm=10,
        height_mm=10,
        min_x_mm=0,
        min_y_mm=0,
        min_z_mm=0,
    )
    result = runner.slice_plate([item], "demo", "plate")

    assert result["ok"] is False
    assert result["error"] == "nothing to slice"
