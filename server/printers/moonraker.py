from __future__ import annotations

import os
from typing import Any

import httpx


class MoonrakerError(Exception):
    def __init__(self, message: str, hint: str = "") -> None:
        super().__init__(message)
        self.hint = hint


def base_url() -> str | None:
    value = os.environ.get("KERF_MOONRAKER_URL", "").strip()
    return value.rstrip("/") if value else None


class MoonrakerAdapter:
    def __init__(self, url: str, client: httpx.AsyncClient | None = None) -> None:
        self.url = url.rstrip("/")
        self._client = client

    async def _call(self, method: str, path: str, **kwargs) -> httpx.Response:
        if self._client is not None:
            return await self._client.request(method, path, **kwargs)
        async with httpx.AsyncClient(base_url=self.url, timeout=10.0) as client:
            return await client.request(method, path, **kwargs)

    async def status(self) -> dict:
        objects = "print_stats&virtual_sdcard&extruder&heater_bed&display_status"
        response = await self._call("GET", f"/printer/objects/query?{objects}")
        if response.status_code != 200:
            raise MoonrakerError(f"Moonraker 返回 HTTP {response.status_code}", "检查 KERF_MOONRAKER_URL")
        result = (response.json() or {}).get("result", {}).get("status", {})
        return normalize_status(result)

    async def upload(self, name: str, data: bytes) -> dict:
        response = await self._call(
            "POST",
            "/server/files/upload",
            data={"root": "gcodes"},
            files={"file": (name, data, "application/octet-stream")},
        )
        if response.status_code != 201:
            raise MoonrakerError(f"上传失败：HTTP {response.status_code}", response.text[:500])
        payload = response.json() or {}
        return {"remotePath": (payload.get("result") or {}).get("item", {}).get("path", name)}

    async def action(self, name: str, remote_path: str | None = None) -> dict:
        endpoints = {
            "pause": "/printer/print/pause",
            "resume": "/printer/print/resume",
            "cancel": "/printer/print/cancel",
        }
        if name == "start":
            if not remote_path:
                raise MoonrakerError("start 需要 remotePath")
            query = httpx.QueryParams({"filename": remote_path})
            path = f"/printer/print/start?{query}"
        elif name in endpoints:
            path = endpoints[name]
        else:
            raise MoonrakerError(f"不支持的动作：{name}", "可用动作：start / pause / resume / cancel")
        response = await self._call("POST", path)
        if response.status_code not in (200, 201):
            raise MoonrakerError(f"Moonraker 动作失败：HTTP {response.status_code}", response.text[:500])
        return {"ok": True, "action": name}


def normalize_status(payload: dict[str, Any]) -> dict:
    stats = payload.get("print_stats", {})
    virtual = payload.get("virtual_sdcard", {})
    extruder = payload.get("extruder", {})
    bed = payload.get("heater_bed", {})
    display = payload.get("display_status", {})

    state_map = {
        "standby": "idle",
        "complete": "idle",
        "cancelled": "idle",
        "printing": "printing",
        "paused": "paused",
        "error": "error",
    }
    state = state_map.get(str(stats.get("state", "")).lower(), "unknown")
    progress = _number(virtual.get("progress"))
    duration_seconds = _number(stats.get("print_duration"))
    remaining_min = None
    if progress and progress > 0 and duration_seconds is not None:
        remaining_min = max(0.0, duration_seconds * (1 - progress) / progress / 60)

    return {
        "state": state,
        "progressPct": round(progress * 100, 2) if progress is not None else _number(display.get("progress")),
        "nozzleTempC": _number(extruder.get("temperature")),
        "nozzleTargetC": _number(extruder.get("target")),
        "bedTempC": _number(bed.get("temperature")),
        "bedTargetC": _number(bed.get("target")),
        "jobName": stats.get("filename") or None,
        "remainingMin": round(remaining_min, 1) if remaining_min is not None else None,
    }


async def moonraker_status() -> dict:
    url = base_url()
    if not url:
        return {
            "ok": False,
            "configured": False,
            "stage": "printer",
            "error": "KERF_MOONRAKER_URL 未配置",
            "hint": "例如 KERF_MOONRAKER_URL=http://10.0.0.50:7125",
        }
    try:
        status = await MoonrakerAdapter(url).status()
        return {"ok": True, "configured": True, "status": status}
    except Exception as error:
        return {
            "ok": False,
            "configured": True,
            "stage": "printer",
            "error": f"{type(error).__name__}: {error}",
            "hint": getattr(error, "hint", ""),
        }


async def moonraker_action(name: str, remote_path: str | None) -> dict:
    url = base_url()
    if not url:
        return {
            "ok": False,
            "configured": False,
            "stage": "printer",
            "error": "KERF_MOONRAKER_URL 未配置",
            "hint": "例如 KERF_MOONRAKER_URL=http://10.0.0.50:7125",
        }
    try:
        result = await MoonrakerAdapter(url).action(name, remote_path)
        return {"ok": True, "configured": True, **result}
    except Exception as error:
        return {
            "ok": False,
            "configured": True,
            "stage": "printer",
            "error": f"{type(error).__name__}: {error}",
            "hint": getattr(error, "hint", ""),
        }


async def moonraker_upload(name: str, data: bytes) -> dict:
    url = base_url()
    if not url:
        return {
            "ok": False,
            "configured": False,
            "stage": "printer",
            "error": "KERF_MOONRAKER_URL 未配置",
            "hint": "例如 KERF_MOONRAKER_URL=http://10.0.0.50:7125",
        }
    try:
        result = await MoonrakerAdapter(url).upload(name, data)
        return {"ok": True, "configured": True, **result}
    except Exception as error:
        return {
            "ok": False,
            "configured": True,
            "stage": "printer",
            "error": f"{type(error).__name__}: {error}",
            "hint": getattr(error, "hint", ""),
        }


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)
