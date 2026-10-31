from __future__ import annotations

import httpx
import pytest

from ai import config

REAL_ASYNC_CLIENT = httpx.AsyncClient


@pytest.fixture()
def isolated_settings(tmp_path, monkeypatch):
    ai_dir = tmp_path / "ai"
    monkeypatch.setattr(config, "AI_DIR", ai_dir)
    monkeypatch.setattr(config, "SETTINGS_PATH", ai_dir / "ai_settings.json")
    monkeypatch.setattr(config, "MESH_DIR", ai_dir / "meshes")
    return ai_dir


def patch_async_client(monkeypatch, handler):
    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return REAL_ASYNC_CLIENT(*args, **kwargs)

    monkeypatch.setattr(config.httpx, "AsyncClient", factory)


def provider(**overrides):
    base = {
        "id": "deep",
        "label": "DeepSeek",
        "baseUrl": "https://api.deepseek.com/v1",
        "model": "deepseek-chat",
        "apiKey": "sk-test-secret",
    }
    base.update(overrides)
    return base


def test_public_settings_masks_provider_keys(isolated_settings):
    config.write_settings({"providers": [provider()]})

    public = config.public_settings()

    assert public["providers"] == [
        {
            "id": "deep",
            "label": "DeepSeek",
            "baseUrl": "https://api.deepseek.com/v1",
            "model": "deepseek-chat",
            "hasKey": True,
        }
    ]
    assert "sk-test-secret" not in str(public)


def test_sanitize_providers_keeps_existing_key_and_clear_with_empty_string():
    stored = [provider()]

    kept = config.sanitize_providers([provider(apiKey=None)], stored)
    cleared = config.sanitize_providers([provider(apiKey="")], stored)

    assert kept[0]["apiKey"] == "sk-test-secret"
    assert cleared[0]["apiKey"] == ""


def test_sanitize_providers_assigns_ids_and_rejects_bad_urls():
    created = config.sanitize_providers(
        [{"label": "本地", "baseUrl": "http://127.0.0.1:8000/v1", "model": "qwen"}]
    )
    assert created[0]["id"].startswith("p")
    assert created[0]["label"] == "本地"

    with pytest.raises(ValueError):
        config.sanitize_providers([{"baseUrl": "ftp://example.com", "model": "x"}])
    with pytest.raises(ValueError):
        config.sanitize_providers([{"baseUrl": "https://example.com/v1", "model": ""}])


async def test_discover_includes_providers_and_ollama_without_capabilities(
    isolated_settings, monkeypatch
):
    config.write_settings({"providers": [provider(apiKey="")]})

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/api/tags"):
            return httpx.Response(
                200,
                json={
                    "models": [
                        {"name": "qwen3:8b", "details": {"family": "qwen3"}},
                        {
                            "name": "llama3.1:8b",
                            "details": {"family": "llama"},
                            "capabilities": ["completion", "tools"],
                        },
                        {
                            "name": "gemma3:4b",
                            "details": {"family": "gemma3"},
                            "capabilities": ["completion"],
                        },
                        {"name": "nomic-embed-text", "details": {"family": "nomic-bert"}},
                    ]
                },
            )
        return httpx.Response(404)

    patch_async_client(monkeypatch, handler)

    models = await config.discover_models()
    by_id = {item["id"]: item for item in models}

    assert by_id["provider:deep"]["baseUrl"] == "https://api.deepseek.com/v1"
    assert by_id["provider:deep"]["needsKey"] is True
    assert "ollama:qwen3:8b" in by_id
    assert by_id["ollama:qwen3:8b"]["available"] is True
    assert by_id["ollama:qwen3:8b"]["tools"] is None
    assert by_id["ollama:llama3.1:8b"]["tools"] is True
    assert by_id["ollama:gemma3:4b"]["available"] is False
    assert by_id["ollama:gemma3:4b"]["tools"] is False
    assert "ollama:nomic-embed-text" not in by_id


async def test_probe_model_reports_success_key_error_and_missing_list(monkeypatch):
    def success(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer sk-test-secret"
        return httpx.Response(200, json={"data": [{"id": "deepseek-chat"}]})

    patch_async_client(monkeypatch, success)
    result = await config.probe_model(provider())
    assert result["ok"] is True
    assert result["message"] == "连接正常"

    def unauthorized(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401)

    patch_async_client(monkeypatch, unauthorized)
    result = await config.probe_model(provider())
    assert result["ok"] is False
    assert "API Key" in result["message"]

    def no_models(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    patch_async_client(monkeypatch, no_models)
    result = await config.probe_model(provider())
    assert result["ok"] is True
    assert "未提供 /models" in result["message"]
