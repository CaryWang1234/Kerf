from __future__ import annotations

import asyncio

import httpx

from printers import bambu
from printers import moonraker


class FakeBambuBridge:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.uploaded: tuple[str, bytes] | None = None

    def status(self) -> dict:
        return {
            "print": {
                "gcode_state": "RUNNING",
                "mc_percent": 42,
                "nozzle_temper": 220.5,
                "bed_temper": 60,
                "subtask_name": "bracket",
                "mc_remaining_time": 18,
            }
        }

    def upload(self, name: str, data: bytes) -> dict:
        self.uploaded = (name, data)
        return {"remotePath": "cache/bracket.gcode"}

    def start(self, remote_path: str) -> dict:
        self.calls.append(f"start:{remote_path}")
        return {"ok": True}

    def pause(self) -> dict:
        self.calls.append("pause")
        return {"ok": True}

    def resume(self) -> dict:
        self.calls.append("resume")
        return {"ok": True}

    def stop(self) -> dict:
        self.calls.append("stop")
        return {"ok": True}


def test_bambu_unconfigured_is_structured(monkeypatch):
    monkeypatch.delenv("BAMBU_SDK_BRIDGE", raising=False)
    result = bambu.status()
    assert result["ok"] is False
    assert result["configured"] is False
    assert "BAMBU_SDK_BRIDGE" in result["error"]
    assert "证书" in result["hint"]


def test_bambu_status_maps_official_fields(monkeypatch):
    bridge = FakeBambuBridge()
    monkeypatch.setattr(bambu, "load_bridge", lambda: (bridge, ""))
    result = bambu.status()
    assert result["ok"] is True
    status = result["status"]
    assert status["state"] == "printing"
    assert status["progressPct"] == 42
    assert status["nozzleTempC"] == 220.5
    assert status["jobName"] == "bracket"
    assert status["remainingMin"] == 18


def test_bambu_actions_and_upload(monkeypatch):
    bridge = FakeBambuBridge()
    monkeypatch.setattr(bambu, "load_bridge", lambda: (bridge, ""))
    assert bambu.action("start", "cache/bracket.gcode")["ok"] is True
    assert bambu.action("pause")["ok"] is True
    assert bambu.action("resume")["ok"] is True
    assert bambu.action("stop")["ok"] is True
    assert bridge.calls == ["start:cache/bracket.gcode", "pause", "resume", "stop"]

    uploaded = bambu.upload("bracket.gcode", b"G28\n")
    assert uploaded["ok"] is True
    assert bridge.uploaded == ("bracket.gcode", b"G28\n")


def test_moonraker_normalize_status():
    status = moonraker.normalize_status(
        {
            "print_stats": {"state": "printing", "filename": "plate.gcode", "print_duration": 600},
            "virtual_sdcard": {"progress": 0.25},
            "extruder": {"temperature": 210, "target": 215},
            "heater_bed": {"temperature": 59, "target": 60},
            "display_status": {"progress": 0.25},
        }
    )
    assert status["state"] == "printing"
    assert status["progressPct"] == 25
    assert status["jobName"] == "plate.gcode"
    assert status["remainingMin"] == 30
    assert status["bedTempC"] == 59


def test_moonraker_http_mapping():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/printer/objects/query":
            return httpx.Response(
                200,
                json={
                    "result": {
                        "status": {
                            "print_stats": {"state": "paused", "filename": "x.gcode"},
                            "virtual_sdcard": {"progress": 0.5},
                            "extruder": {"temperature": 200, "target": 200},
                            "heater_bed": {"temperature": 60, "target": 60},
                        }
                    }
                },
            )
        if request.url.path == "/printer/print/start":
            assert request.url.params["filename"] == "x.gcode"
            return httpx.Response(200, json={"result": "ok"})
        return httpx.Response(404)

    transport = httpx.MockTransport(handler)
    client = httpx.AsyncClient(transport=transport, base_url="http://printer")
    adapter = moonraker.MoonrakerAdapter("http://printer", client=client)

    status = asyncio.run(adapter.status())
    assert status["state"] == "paused"
    assert status["progressPct"] == 50

    result = asyncio.run(adapter.action("start", "x.gcode"))
    assert result == {"ok": True, "action": "start"}
    asyncio.run(client.aclose())
