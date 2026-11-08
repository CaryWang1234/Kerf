from __future__ import annotations

import main


def test_setup_reports_unconfigured_without_secrets(monkeypatch):
    for name in (
        "BAMBU_SDK_BRIDGE",
        "KERF_MOONRAKER_URL",
        "KERF_PRINTABLES_TOKEN",
        "KERF_THINGIVERSE_TOKEN",
        "KERF_MAKERWORLD_TOKEN",
    ):
        monkeypatch.delenv(name, raising=False)

    payload = main.setup()
    assert payload["ok"] is True
    assert payload["printers"]["bambu"]["configured"] is False
    assert payload["printers"]["bambu"]["env"] == "BAMBU_SDK_BRIDGE"
    assert payload["printers"]["moonraker"]["configured"] is False
    sources = {item["id"]: item for item in payload["sources"]}
    assert set(sources) == {"printables", "thingiverse", "makerworld"}
    assert all(item["configured"] is False for item in sources.values())
    assert all(item["env"].startswith("KERF_") for item in sources.values())


def test_setup_reports_configured_sources(monkeypatch):
    monkeypatch.setenv("KERF_PRINTABLES_TOKEN", "secret-value")
    monkeypatch.setenv("KERF_MOONRAKER_URL", "http://10.0.0.50:7125")
    payload = main.setup()
    sources = {item["id"]: item for item in payload["sources"]}
    assert sources["printables"]["configured"] is True
    assert sources["thingiverse"]["configured"] is False
    assert payload["printers"]["moonraker"]["configured"] is True
    # 只报告配没配，令牌值不进响应
    assert "secret-value" not in str(payload)


def test_setup_rejects_bad_bridge_spec(monkeypatch):
    monkeypatch.setenv("BAMBU_SDK_BRIDGE", "not-a-factory")
    payload = main.setup()
    assert payload["printers"]["bambu"]["configured"] is False
    assert "module:factory" in payload["printers"]["bambu"]["error"]