from __future__ import annotations

import os

import main
import pytest
from fastapi import HTTPException


@pytest.fixture
def gcode_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("KERF_GCODE_DIR", str(tmp_path))
    (tmp_path / "job.gcode").write_text("; kerf gcode", encoding="utf-8")
    return tmp_path


def test_list_recent_gcode_newest_first(gcode_dir):
    older = gcode_dir / "older.gcode"
    older.write_bytes(b"; old")
    now = 1_700_000_000
    os.utime(gcode_dir / "job.gcode", (now + 100, now + 100))
    os.utime(older, (now, now))
    payload = main.list_gcode()
    names = [item["filename"] for item in payload["items"]]
    assert names == ["job.gcode", "older.gcode"]
    assert payload["items"][0]["bytes"] == len("; kerf gcode")
    assert payload["items"][0]["updatedAt"] == (now + 100) * 1000


def test_list_empty_when_dir_missing(tmp_path, monkeypatch):
    monkeypatch.setenv("KERF_GCODE_DIR", str(tmp_path / "missing"))
    assert main.list_gcode()["items"] == []


def test_download_serves_file_inside_dir(gcode_dir):
    response = main.download_gcode("job.gcode")
    assert response.status_code == 200
    assert str(response.path) == str(gcode_dir / "job.gcode")


def test_missing_file_is_404(gcode_dir):
    with pytest.raises(HTTPException) as exc:
        main.download_gcode("nope.gcode")
    assert exc.value.status_code == 404


def test_path_traversal_is_404(gcode_dir):
    (gcode_dir.parent / "secret.gcode").write_text("secret", encoding="utf-8")
    with pytest.raises(HTTPException) as exc:
        main.download_gcode("../secret.gcode")
    assert exc.value.status_code == 404