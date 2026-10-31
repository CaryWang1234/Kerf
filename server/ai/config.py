from __future__ import annotations

import json
import os
import threading
from pathlib import Path

import httpx

from config import DATA_DIR

AI_DIR = DATA_DIR / "ai"
SETTINGS_PATH = AI_DIR / "ai_settings.json"
MESH_DIR = AI_DIR / "meshes"

OLLAMA_BASE = os.environ.get("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")

DEFAULT_SETTINGS = {
    "model": "",
    "approvalMode": "auto",
    "custom": {
        "label": "自定义端点",
        "baseUrl": "",
        "model": "",
        "apiKey": "",
    },
}

CLOUD_PRESETS = [
    {
        "id": "deepseek",
        "label": "DeepSeek · deepseek-chat",
        "provider": "deepseek",
        "baseUrl": "https://api.deepseek.com/v1",
        "model": "deepseek-chat",
        "env": "DEEPSEEK_API_KEY",
    },
    {
        "id": "openai",
        "label": "OpenAI · gpt-4o-mini",
        "provider": "openai",
        "baseUrl": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "env": "OPENAI_API_KEY",
    },
]

_lock = threading.Lock()


class ModelUnavailable(Exception):
    def __init__(self, message: str, hint: str = "") -> None:
        super().__init__(message)
        self.message = message
        self.hint = hint


def ensure_dirs() -> None:
    AI_DIR.mkdir(parents=True, exist_ok=True)
    MESH_DIR.mkdir(parents=True, exist_ok=True)


def _merge(base: dict, patch: dict) -> dict:
    result = json.loads(json.dumps(base))
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = {**result[key], **value}
        else:
            result[key] = value
    return result


def read_settings() -> dict:
    ensure_dirs()
    if not SETTINGS_PATH.is_file():
        return json.loads(json.dumps(DEFAULT_SETTINGS))
    try:
        stored = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return json.loads(json.dumps(DEFAULT_SETTINGS))
    settings = _merge(DEFAULT_SETTINGS, stored)
    if settings.get("approvalMode") not in {"auto", "manual"}:
        settings["approvalMode"] = "auto"
    return settings


def write_settings(patch: dict) -> dict:
    with _lock:
        settings = _merge(read_settings(), patch)
        if settings.get("approvalMode") not in {"auto", "manual"}:
            settings["approvalMode"] = "auto"
        SETTINGS_PATH.write_text(
            json.dumps(settings, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    return settings


def public_settings(settings: dict | None = None) -> dict:
    settings = settings or read_settings()
    custom = settings.get("custom") or {}
    return {
        "model": settings.get("model", ""),
        "approvalMode": settings.get("approvalMode", "auto"),
        "custom": {
            "label": custom.get("label", "自定义端点"),
            "baseUrl": custom.get("baseUrl", ""),
            "model": custom.get("model", ""),
            "hasKey": bool(custom.get("apiKey")),
        },
    }


def _custom_model(settings: dict) -> dict | None:
    custom = settings.get("custom") or {}
    base_url = str(custom.get("baseUrl", "")).strip()
    model_name = str(custom.get("model", "")).strip()
    if not base_url or not model_name:
        return None
    api_key = str(custom.get("apiKey", "")).strip() or os.environ.get("KERF_AI_API_KEY", "").strip()
    return {
        "id": "custom",
        "label": str(custom.get("label") or model_name),
        "provider": "custom",
        "baseUrl": base_url.rstrip("/"),
        "model": model_name,
        "available": True,
        "needsKey": not bool(api_key) and not _is_local(base_url),
        "hasKey": bool(api_key),
        "apiKey": api_key,
    }


def _is_local(url: str) -> bool:
    lowered = url.lower()
    return "127.0.0.1" in lowered or "localhost" in lowered


async def discover_models() -> list[dict]:
    settings = read_settings()
    models: list[dict] = []
    seen: set[str] = set()

    def add(item: dict) -> None:
        if item["id"] in seen:
            return
        seen.add(item["id"])
        models.append(item)

    env_base = os.environ.get("KERF_AI_BASE_URL", "").strip()
    env_model = os.environ.get("KERF_AI_MODEL", "").strip()
    if env_base and env_model:
        key = os.environ.get("KERF_AI_API_KEY", "").strip()
        add(
            {
                "id": "env",
                "label": f"环境变量 · {env_model}",
                "provider": "env",
                "baseUrl": env_base.rstrip("/"),
                "model": env_model,
                "available": True,
                "needsKey": not bool(key) and not _is_local(env_base),
                "hasKey": bool(key),
                "apiKey": key,
            }
        )

    custom = _custom_model(settings)
    if custom:
        add(custom)

    for preset in CLOUD_PRESETS:
        key = os.environ.get(preset["env"], "").strip()
        if not key:
            continue
        add(
            {
                "id": preset["id"],
                "label": preset["label"],
                "provider": preset["provider"],
                "baseUrl": preset["baseUrl"],
                "model": preset["model"],
                "available": True,
                "needsKey": False,
                "hasKey": True,
                "apiKey": key,
            }
        )

    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{OLLAMA_BASE}/api/tags")
            if response.status_code == 200:
                for item in response.json().get("models", []):
                    capabilities = item.get("capabilities") or []
                    if "tools" not in capabilities:
                        continue
                    name = item.get("name") or item.get("model")
                    if not name:
                        continue
                    add(
                        {
                            "id": f"ollama:{name}",
                            "label": f"Ollama · {name}",
                            "provider": "ollama",
                            "baseUrl": f"{OLLAMA_BASE}/v1",
                            "model": name,
                            "available": True,
                            "needsKey": False,
                            "hasKey": True,
                            "apiKey": "",
                        }
                    )
    except Exception:
        pass

    return models


def strip_private(models: list[dict]) -> list[dict]:
    return [{key: value for key, value in model.items() if key != "apiKey"} for model in models]


async def resolve_model(model_id: str | None = None) -> dict:
    settings = read_settings()
    models = await discover_models()
    wanted = (model_id or settings.get("model") or "").strip()
    if wanted:
        for model in models:
            if model["id"] == wanted:
                break
        else:
            raise ModelUnavailable(
                f"模型不可用：{wanted}",
                "在设置里重新选择模型；本地模型需要先启动 Ollama",
            )
    else:
        if not models:
            raise ModelUnavailable(
                "没有可用的 AI 模型",
                "启动本机 Ollama 并拉取支持 tools 的模型，或在设置里填写 OpenAI 兼容端点",
            )
        model = models[0]
    if not model.get("available"):
        raise ModelUnavailable(f"模型不可用：{model.get('label')}", "检查端点与 API Key")
    if model.get("needsKey") and not model.get("hasKey"):
        raise ModelUnavailable(f"模型缺少 API Key：{model.get('label')}", "在设置里填写 API Key")
    return model
