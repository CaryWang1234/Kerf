from __future__ import annotations

import importlib
import os
from typing import Protocol


class BambuBridge(Protocol):
    """官方 SDK 桥接协议。

    由使用者提供一个实现了这些方法的 Python 对象（通常是对
    bambu-machine-tools / 官方开发者 SDK 的薄封装），通过环境变量
    BAMBU_SDK_BRIDGE=module:factory 注入。Kerf 不内置任何厂商凭据，
    也不绕过设备证书。
    """

    def status(self) -> dict: ...

    def upload(self, name: str, data: bytes) -> dict: ...

    def start(self, remote_path: str) -> dict: ...

    def pause(self) -> dict: ...

    def resume(self) -> dict: ...

    def stop(self) -> dict: ...


REQUIRED_METHODS = ("status", "upload", "start", "pause", "resume", "stop")
_HINT = (
    "设置 BAMBU_SDK_BRIDGE=module:factory 指向官方 SDK 封装；"
    "X2D 的局域网直连需要设备证书，本地访问码 MQTT 不可用"
)


def load_bridge() -> tuple[BambuBridge | None, str]:
    spec = os.environ.get("BAMBU_SDK_BRIDGE", "").strip()
    if not spec:
        return None, "BAMBU_SDK_BRIDGE 未配置"
    if ":" not in spec:
        return None, "BAMBU_SDK_BRIDGE 需要 module:factory 格式"
    module_name, factory_name = spec.split(":", 1)
    try:
        module = importlib.import_module(module_name)
        factory = getattr(module, factory_name)
        bridge = factory()
    except Exception as error:  # 第三方 SDK 不可控，保留原因
        return None, f"加载官方 SDK 桥接失败：{type(error).__name__}: {error}"

    missing = [name for name in REQUIRED_METHODS if not callable(getattr(bridge, name, None))]
    if missing:
        return None, f"桥接对象缺少方法：{', '.join(missing)}"
    return bridge, ""


def normalize_status(raw: dict) -> dict:
    payload = raw.get("print", raw) if isinstance(raw, dict) else {}
    state_map = {
        "IDLE": "idle",
        "FINISH": "idle",
        "RUNNING": "printing",
        "PREPARE": "printing",
        "SLICING": "printing",
        "PAUSE": "paused",
        "PAUSED": "paused",
        "FAILED": "error",
    }
    state = state_map.get(str(payload.get("gcode_state", "")).upper(), "unknown")
    return {
        "state": state,
        "progressPct": _number(payload.get("mc_percent")),
        "nozzleTempC": _number(payload.get("nozzle_temper")),
        "nozzleTargetC": _number(payload.get("nozzle_target_temper")),
        "bedTempC": _number(payload.get("bed_temper")),
        "bedTargetC": _number(payload.get("bed_target_temper")),
        "jobName": payload.get("subtask_name") or payload.get("gcode_file"),
        "remainingMin": _number(payload.get("mc_remaining_time")),
        "raw": raw,
    }


def status() -> dict:
    bridge, reason = load_bridge()
    if bridge is None:
        return {
            "ok": False,
            "configured": False,
            "stage": "printer",
            "error": reason,
            "hint": _HINT,
        }
    try:
        return {"ok": True, "configured": True, "status": normalize_status(bridge.status())}
    except Exception as error:
        return _failure(error)


def action(name: str, remote_path: str | None = None) -> dict:
    if name not in {"start", "pause", "resume", "stop"}:
        return {
            "ok": False,
            "configured": True,
            "stage": "printer",
            "error": f"不支持的动作：{name}",
            "hint": "可用动作：start / pause / resume / stop",
        }
    bridge, reason = load_bridge()
    if bridge is None:
        return {"ok": False, "configured": False, "stage": "printer", "error": reason, "hint": _HINT}
    try:
        if name == "start":
            if not remote_path:
                return {
                    "ok": False,
                    "configured": True,
                    "stage": "printer",
                    "error": "start 需要 remotePath",
                    "hint": "先上传文件，再传入远程路径",
                }
            result = bridge.start(remote_path)
        else:
            result = getattr(bridge, name)()
        return {"ok": True, "configured": True, "action": name, "result": result}
    except Exception as error:
        return _failure(error)


def upload(name: str, data: bytes) -> dict:
    bridge, reason = load_bridge()
    if bridge is None:
        return {"ok": False, "configured": False, "stage": "printer", "error": reason, "hint": _HINT}
    try:
        return {"ok": True, "configured": True, "result": bridge.upload(name, data)}
    except Exception as error:
        return _failure(error)


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _failure(error: Exception) -> dict:
    return {
        "ok": False,
        "configured": True,
        "stage": "printer",
        "error": f"{type(error).__name__}: {error}",
        "hint": "检查官方 SDK 连接状态与凭据",
    }
