from __future__ import annotations

import io
import sys
import zipfile
from pathlib import Path

from plate import PlateItem, build_3mf, gcode_filename, nest
from slicers import registry, runner


def cube_items(count: int = 8, size: float = 40.0, material: str = "pla") -> list[PlateItem]:
    vertices = [
        -size / 2, -size / 2, 0,
        size / 2, -size / 2, 0,
        size / 2, size / 2, 0,
        -size / 2, size / 2, 0,
        -size / 2, -size / 2, 10,
        size / 2, -size / 2, 10,
        size / 2, size / 2, 10,
        -size / 2, size / 2, 10,
    ]
    indices = [
        0, 1, 2, 0, 2, 3,
        4, 6, 5, 4, 7, 6,
        0, 4, 5, 0, 5, 1,
        1, 5, 6, 1, 6, 2,
        2, 6, 7, 2, 7, 3,
        3, 7, 4, 3, 4, 0,
    ]
    return [
        PlateItem(
            instance_id=f"i{index}",
            part_id=f"p{index}",
            name=f"part-{index}",
            material_id=material,
            positions=vertices,
            indices=indices,
            width_mm=size,
            depth_mm=size,
            height_mm=10,
            min_x_mm=-size / 2,
            min_y_mm=-size / 2,
            min_z_mm=0,
        )
        for index in range(count)
    ]


def test_nest_places_eight_parts_with_spacing():
    items = cube_items()
    placements = nest(items)
    assert len(placements) == 8
    for placement in placements:
        x, y, z = placement["offsetMm"]
        assert 5 <= x <= 220 - 5 - 40
        assert 5 <= y <= 220 - 5 - 40
        assert z == 0

    rects = []
    for placement in placements:
        x, y, _ = placement["offsetMm"]
        rects.append((x, y, x + 40, y + 40))
    for first in range(len(rects)):
        for second in range(first + 1, len(rects)):
            a = rects[first]
            b = rects[second]
            overlap = not (a[2] + 5 <= b[0] or b[2] + 5 <= a[0] or a[3] + 5 <= b[1] or b[3] + 5 <= a[1])
            assert not overlap


def test_build_3mf_contains_all_objects():
    items = cube_items(4)
    placements = nest(items)
    data = build_3mf(items, placements)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = set(archive.namelist())
        assert {"[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"} <= names
        model = archive.read("3D/3dmodel.model").decode("utf-8")
    assert model.count("<object id=") == 8
    assert model.count("<item objectid=") == 4


def test_gcode_filename_is_stable_and_sanitized():
    name = gcode_filename("asm-1", "手机支架 / v2", b"G28\n")
    assert name.startswith("asm-1_") and name.endswith(".gcode")
    assert " " not in name and "/" not in name
    assert gcode_filename("asm-1", "手机支架 / v2", b"G28\n") == name


def test_unconfigured_slice_is_structured(monkeypatch, tmp_path):
    monkeypatch.setattr(runner.registry, "discover_engines", lambda: [])
    monkeypatch.setenv("KERF_ORCA", str(tmp_path / "missing.exe"))
    result = runner.slice_plate(cube_items(1), "asm")
    assert result["ok"] is False
    assert result["stage"] == "slice"


def test_slice_with_fake_orca(monkeypatch, tmp_path):
    fake = tmp_path / "fake_orca.py"
    fake.write_text(
        "import pathlib, sys\n"
        "args = sys.argv\n"
        "out = pathlib.Path(args[args.index('--outputdir') + 1])\n"
        "out.mkdir(parents=True, exist_ok=True)\n"
        "(out / 'plate_1.gcode').write_bytes(b'G28\\nG1 X10 Y10\\n')\n",
        encoding="utf-8",
    )
    settings = tmp_path / "machine.json"
    filaments = tmp_path / "filament.json"
    settings.write_text("{}", encoding="utf-8")
    filaments.write_text("{}", encoding="utf-8")
    gcode_dir = tmp_path / "gcode"
    engine = registry.Engine("orca", "OrcaSlicer", (sys.executable, str(fake)), ())

    monkeypatch.setattr(runner.registry, "discover_engines", lambda: [engine])
    monkeypatch.setenv("KERF_ORCA", f"{sys.executable} {fake}")
    monkeypatch.setenv("KERF_ORCA_SETTINGS", str(settings))
    monkeypatch.setenv("KERF_ORCA_FILAMENTS", str(filaments))
    monkeypatch.setenv("KERF_GCODE_DIR", str(gcode_dir))

    result = runner.slice_plate(cube_items(2), "asm-1", "plate")
    assert result["ok"] is True
    assert result["engine"] == "orca"
    assert result["filename"].startswith("asm-1_plate_")
    assert Path(result["gcodePath"]).is_file()
    assert Path(result["gcodePath"]).read_bytes() == b"G28\nG1 X10 Y10\n"
