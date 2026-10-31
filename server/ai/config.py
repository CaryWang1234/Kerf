from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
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
    "providers": [],
    "custom": {
        "label": "自定义端点",
        "baseUrl": "",
        "model": "",
        "apiKey": "",
    },
}

MAX_PROVIDERS = 12
PROVIDER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")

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
        "providers": [
            {
                "id": provider.get("id", ""),
                "label": provider.get("label", ""),
                "baseUrl": provider.get("baseUrl", ""),
                "model": provider.get("model", ""),
                "hasKey": bool(provider.get("apiKey")),
            }
            for provider in settings.get("providers") or []
            if provider.get("id")
        ],
        "custom": {
            "label": custom.get("label", "自定义端点"),
            "baseUrl": custom.get("baseUrl", ""),
            "model": custom.get("model", ""),
            "hasKey": bool(custom.get("apiKey")),
        },
    }


def sanitize_providers(values: list[dict], current: list[dict] | None = None) -> list[dict]:
    """合并 provider 列表；apiKey 缺省时沿用已保存的密钥，空字符串表示清除。"""
    stored = {str(item.get("id", "")): item for item in current or []}
    providers: list[dict] = []
    seen: set[str] = set()
    for value in values[:MAX_PROVIDERS]:
        provider_id = str(value.get("id") or "").strip()
        if not PROVIDER_ID_RE.match(provider_id):
            provider_id = "p" + uuid.uuid4().hex[:8]
        while provider_id in seen:
            provider_id = "p" + uuid.uuid4().hex[:8]
        seen.add(provider_id)

        base_url = str(value.get("baseUrl") or "").strip().rstrip("/")
        model_name = str(value.get("model") or "").strip()
        if not base_url.startswith(("http://", "https://")):
            raise ValueError("Base URL 必须以 http:// 或 https:// 开头")
        if not model_name:
            raise ValueError("模型名不能为空")
        label = str(value.get("label") or "").strip() or model_name
        api_key = value.get("apiKey")
        if api_key is None:
            api_key = stored.get(provider_id, {}).get("apiKey", "")
        providers.append(
            {
                "id": provider_id,
                "label": label[:60],
                "baseUrl": base_url,
                "model": model_name[:120],
                "apiKey": str(api_key or "").strip(),
            }
        )
    return providers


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
        "tools": None,
    }


def _is_local(url: str) -> bool:
    lowered = url.lower()
    return "127.0.0.1" in lowered or "localhost" in lowered


def _provider_model(provider: dict) -> dict | None:
    base_url = str(provider.get("baseUrl", "")).strip().rstrip("/")
    model_name = str(provider.get("model", "")).strip()
    if not base_url or not model_name:
        return None
    api_key = str(provider.get("apiKey", "")).strip()
    label = str(provider.get("label") or model_name).strip()
    display = label if label == model_name else f"{label} · {model_name}"
    return {
        "id": f"provider:{provider.get('id', '')}",
        "label": display,
        "provider": "custom",
        "baseUrl": base_url,
        "model": model_name,
        "available": True,
        "needsKey": not bool(api_key) and not _is_local(base_url),
        "hasKey": bool(api_key),
        "apiKey": api_key,
        "tools": None,
    }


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
                "tools": None,
            }
        )

    custom = _custom_model(settings)
    if custom:
        add(custom)

    for provider in settings.get("providers") or []:
        model = _provider_model(provider)
        if model:
            add(model)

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
                "tools": None,
            }
        )

    ollama_models: list[dict] = []
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{OLLAMA_BASE}/api/tags")
            if response.status_code == 200:
                for item in response.json().get("models", []):
                    name = item.get("name") or item.get("model")
                    if not name:
                        continue
                    family = str((item.get("details") or {}).get("family", "")).lower()
                    lowered = str(name).lower()
                    if "embed" in lowered or "bge" in lowered or lowered.startswith("e5-"):
                        continue
                    if "bert" in family:
                        continue
                    capabilities = item.get("capabilities")
                    supports_tools = (
                        None if not isinstance(capabilities, list) else "tools" in capabilities
                    )
                    ollama_models.append(
                        {
                            "id": f"ollama:{name}",
                            "label": f"Ollama · {name}",
                            "provider": "ollama",
                            "baseUrl": f"{OLLAMA_BASE}/v1",
                            "model": name,
                            "available": supports_tools is not False,
                            "needsKey": False,
                            "hasKey": True,
                            "apiKey": "",
                            "tools": supports_tools,
                        }
                    )
    except Exception:
        pass

    ollama_models.sort(key=lambda item: (item["tools"] is False, item["label"].lower()))
    for item in ollama_models:
        add(item)

    return models


def strip_private(models: list[dict]) -> list[dict]:
    return [{key: value for key, value in model.items() if key != "apiKey"} for model in models]


async def probe_model(model: dict) -> dict:
    """用 GET /models 验证端点、密钥与模型名，不消耗生成额度。"""
    base_url = str(model.get("baseUrl", "")).rstrip("/")
    headers = {}
    if model.get("apiKey"):
        headers["authorization"] = f"Bearer {model['apiKey']}"
    started = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.get(f"{base_url}/models", headers=headers)
    except httpx.TimeoutException:
        return {"ok": False, "message": "连接超时", "hint": "检查 Base URL、网络或本地服务是否启动"}
    except httpx.HTTPError as error:
        return {"ok": False, "message": f"无法连接：{error}", "hint": "检查 Base URL 与端口"}
    latency_ms = int((time.perf_counter() - started) * 1000)

    if response.status_code in {401, 403}:
        return {
            "ok": False,
            "message": f"API Key 无效（HTTP {response.status_code}）",
            "hint": "重新填写密钥后重试",
            "latencyMs": latency_ms,
        }
    if response.status_code >= 500:
        return {
            "ok": False,
            "message": f"端点返回 HTTP {response.status_code}",
            "hint": "端点内部错误，检查服务日志",
            "latencyMs": latency_ms,
        }
    if response.status_code == 404:
        return {
            "ok": True,
            "message": "端点可访问，但未提供 /models 列表",
            "hint": "直接发一条消息验证模型是否可用",
            "latencyMs": latency_ms,
        }

    names: list[str] = []
    try:
        payload = response.json()
        names = [str(item.get("id")) for item in payload.get("data") or [] if item.get("id")]
    except (ValueError, AttributeError):
        pass
    model_name = str(model.get("model", ""))
    matched = any(name == model_name or name.endswith(f"/{model_name}") for name in names)
    if names and not matched:
        return {
            "ok": True,
            "message": "端点可访问，但模型名未出现在列表中",
            "hint": f"可用模型：{', '.join(names[:4])}",
            "latencyMs": latency_ms,
            "models": names[:20],
        }
    return {
        "ok": True,
        "message": "连接正常",
        "hint": "",
        "latencyMs": latency_ms,
        "models": names[:20],
    }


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
