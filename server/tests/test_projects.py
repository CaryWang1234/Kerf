from __future__ import annotations

import json

import config
import projects
import pytest


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    return tmp_path


def test_save_list_last_and_reload():
    projects.save_project(
        {"id": "p1", "name": "手机支架", "origin": "model", "data": {"scad": {"modelName": "a.scad"}}}
    )
    projects.save_project(
        {"id": "p2", "name": "底座", "origin": "import", "data": {"assembly": {"id": "asm"}}}
    )

    entries = projects.list_projects()
    assert [entry["id"] for entry in entries] == ["p2", "p1"]
    assert entries[0] == {
        "id": "p2",
        "name": "底座",
        "origin": "import",
        "updatedAt": entries[0]["updatedAt"],
        "hasAssembly": True,
        "hasScad": False,
    }

    last = projects.last_project()
    assert last is not None
    assert last["schema"] == projects.SCHEMA
    assert last["data"]["assembly"]["id"] == "asm"

    record = projects.load_project("p1")
    assert record is not None
    assert record["data"]["scad"]["modelName"] == "a.scad"
    assert projects.load_project("missing") is None


def test_resave_moves_project_to_front_without_duplicating():
    projects.save_project({"id": "a", "name": "A", "data": {}})
    projects.save_project({"id": "b", "name": "B", "data": {}})
    projects.save_project({"id": "a", "name": "A2", "data": {}})

    entries = projects.list_projects()
    assert [entry["id"] for entry in entries] == ["a", "b"]
    assert entries[0]["name"] == "A2"


def test_names_fall_back_instead_of_blank():
    entry = projects.save_project({"id": "blank", "name": "   ", "data": {}})
    assert entry["name"] == projects.DEFAULT_NAME


def test_delete_removes_file_and_index_entry(data_dir):
    projects.save_project({"id": "gone", "name": "Gone", "data": {}})
    path = data_dir / "projects" / "gone.json"
    assert path.is_file()

    assert projects.delete_project("gone") is True
    assert not path.is_file()
    assert projects.list_projects() == []
    assert projects.delete_project("gone") is False


def test_index_drops_projects_whose_file_vanished(data_dir):
    projects.save_project({"id": "lost", "name": "Lost", "data": {}})
    (data_dir / "projects" / "lost.json").unlink()
    assert projects.list_projects() == []
    assert projects.last_project() is None


def test_ids_cannot_escape_the_projects_dir():
    with pytest.raises(ValueError):
        projects.save_project({"id": "../escape", "name": "x", "data": {}})
    with pytest.raises(ValueError):
        projects.load_project("a/b")


def test_saved_file_is_utf8_json(data_dir):
    projects.save_project({"id": "u", "name": "零件", "data": {"scad": {"source": "// 注释"}}})
    raw = (data_dir / "projects" / "u.json").read_text(encoding="utf-8")
    assert "零件" in raw
    assert json.loads(raw)["data"]["scad"]["source"] == "// 注释"
