from __future__ import annotations

import subprocess
import sys

from fastapi.testclient import TestClient

from config import find_openscad
from main import app

client = TestClient(app)


def test_health_reports_openscad():
    response = client.get("/api/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert "openscad" in payload
    assert payload["openscad"]["available"] == (find_openscad() is not None)


def test_version_has_one_source():
    """/api/health、FastAPI 元数据与 pyproject 必须报同一个版本（scripts/version.mjs 的服务端兜底）。"""
    from pathlib import Path

    from app_version import APP_VERSION
    from main import app as fastapi_app

    assert client.get("/api/health").json()["version"] == APP_VERSION
    assert fastapi_app.version == APP_VERSION
    pyproject = (Path(__file__).resolve().parents[1] / "pyproject.toml").read_text(encoding="utf-8")
    assert f'version = "{APP_VERSION}"' in pyproject


def test_params_endpoint():
    response = client.post("/api/params", json={"source": "x = 1; // [0:10]\n"})
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["params"][0]["name"] == "x"


def test_fastener_endpoint():
    response = client.post("/api/fasteners/lookup", json={"family": "socket_head_cap", "spec": "M3x8"})
    assert response.status_code == 200
    assert response.json()["spec"]["size"] == "M3"


def test_default_model_endpoint():
    response = client.get("/api/model/default")
    assert response.status_code == 200
    payload = response.json()
    assert payload["name"] == "phone-holder.scad"
    assert "pipeDiaMm = 22" in payload["source"]


def test_every_tool_has_help_cli():
    for module in ("tools.render_model", "tools.inspect_mesh", "tools.extract_params", "tools.lookup_fastener"):
        completed = subprocess.run(
            [sys.executable, "-m", module, "--help"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
        assert completed.returncode == 0, completed.stderr
