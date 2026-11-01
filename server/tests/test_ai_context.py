from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from ai import agent, store
from main import app

client = TestClient(app)

SNAPSHOT = {
    "page": "print",
    "origin": "model",
    "modelName": "phone-holder.scad",
    "phase": "ready",
    "renderError": None,
    "issues": ["最小壁厚 0.6mm 低于 0.8mm"],
    "assembly": {
        "name": "phone-holder",
        "parts": 2,
        "instances": 3,
        "sizeMm": [76.0, 24.0, 32.0],
        "triangles": 4200,
    },
    "params": [{"name": "pipeDiaMm", "value": 22.0, "min": 16.0, "max": 30.0}],
    "bom": {
        "printable": [{"name": "主体", "qty": 1}],
        "purchased": [{"name": "M3 垫片", "qty": 4}],
    },
    "plate": {"count": 8, "bedMm": 220.0},
    "slice": {"ok": True, "file": "plate.gcode", "printTime": "45m"},
    "printers": {"bambu": "idle", "moonraker": "未配置"},
    "slicer": {"engine": "Bambu Studio", "layerHeightMm": 0.24, "infillPct": 15},
    "updatedAt": 1_700_000_000,
}


@pytest.fixture()
def isolated_store(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "DB_PATH", tmp_path / "kerf_ai.db")
    monkeypatch.setattr(store, "MESH_DIR", tmp_path / "meshes")
    monkeypatch.setattr(store, "ensure_dirs", lambda: None)
    store.init_db()
    return tmp_path


@pytest.fixture()
def session(isolated_store):
    return store.create_session()


def test_context_round_trip(session):
    response = client.post(f"/api/ai/sessions/{session['id']}/context", json={"context": SNAPSHOT})
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert store.load_context(session["id"])["page"] == "print"

    payload = client.get(f"/api/ai/sessions/{session['id']}").json()
    assert payload["context"]["slice"]["file"] == "plate.gcode"


def test_missing_session_is_404(isolated_store):
    response = client.post("/api/ai/sessions/nope/context", json={"context": SNAPSHOT})
    assert response.status_code == 404


def test_oversized_snapshot_is_refused(session):
    huge = dict(SNAPSHOT, source="x" * 40_000)
    response = client.post(f"/api/ai/sessions/{session['id']}/context", json={"context": huge})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert "字符" in body["error"]
    assert store.load_context(session["id"]) == {}


def test_system_prompt_renders_snapshot(session):
    store.save_context(session["id"], SNAPSHOT)
    fresh = store.get_session(session["id"])
    prompt = agent.build_system_prompt(fresh, fresh["workspace"], {"label": "fake"}, "auto")

    assert "当前页面：print（来源 model）" in prompt
    assert "装配：phone-holder，零件 2 / 实例 3" in prompt
    assert "pipeDiaMm=22.0" in prompt
    assert "BOM 需采购：M3 垫片×4" in prompt
    assert "切片产物：plate.gcode，预计 45m" in prompt
    assert "bambu=idle" in prompt
    assert "最小壁厚 0.6mm" in prompt


def test_system_prompt_says_when_snapshot_absent(session):
    prompt = agent.build_system_prompt(session, session["workspace"], {"label": "fake"}, "auto")
    assert "（前端尚未上报快照）" in prompt
    assert "工作台快照" in prompt
