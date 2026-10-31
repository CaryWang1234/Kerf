from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ai import agent, store
from ai.config import (
    discover_models,
    probe_model,
    public_settings,
    read_settings,
    sanitize_providers,
    strip_private,
    write_settings,
)
from ai.tools import ToolRunner
from tools import extract_params as params_tool

router = APIRouter(prefix="/api/ai", tags=["ai"])
store.init_db()


class ChatRequest(BaseModel):
    message: str
    model: str | None = None
    approvalMode: str | None = None


class SessionCreate(BaseModel):
    title: str = "新对话"


class SessionUpdate(BaseModel):
    title: str | None = None
    approvalMode: str | None = None
    model: str | None = None


class WorkspaceUpdate(BaseModel):
    source: str | None = None
    values: dict[str, float] | None = None
    modelName: str | None = None
    render: bool = True


class ApprovalRequest(BaseModel):
    decision: str = Field(pattern="^(approve|deny)$")


class CustomSettings(BaseModel):
    label: str = ""
    baseUrl: str = ""
    model: str = ""
    apiKey: str | None = None


class ProviderSettings(BaseModel):
    id: str | None = None
    label: str = ""
    baseUrl: str = ""
    model: str = ""
    apiKey: str | None = None


class SettingsUpdate(BaseModel):
    model: str | None = None
    approvalMode: str | None = None
    providers: list[ProviderSettings] | None = None
    custom: CustomSettings | None = None


class ModelTestRequest(BaseModel):
    modelId: str


@router.get("/models")
async def models() -> dict:
    catalog = await discover_models()
    return {"ok": True, "models": strip_private(catalog)}


@router.post("/models/test")
async def test_model(request: ModelTestRequest) -> dict:
    catalog = await discover_models()
    model = next((item for item in catalog if item["id"] == request.modelId), None)
    if model is None:
        return {"ok": False, "message": "模型不存在或已移除", "hint": "刷新模型列表后重试"}
    result = await probe_model(model)
    return {"ok": bool(result.get("ok")), "model": strip_private([model])[0], **result}


@router.get("/settings")
def get_settings() -> dict:
    return {"ok": True, "settings": public_settings()}


@router.put("/settings")
def put_settings(request: SettingsUpdate) -> dict:
    patch: dict = {}
    if request.model is not None:
        patch["model"] = request.model
    if request.approvalMode is not None:
        if request.approvalMode not in {"auto", "manual"}:
            return {"ok": False, "error": "approvalMode 只能是 auto 或 manual"}
        patch["approvalMode"] = request.approvalMode
    if request.custom is not None:
        custom = {
            "label": request.custom.label.strip() or "自定义端点",
            "baseUrl": request.custom.baseUrl.strip(),
            "model": request.custom.model.strip(),
        }
        if request.custom.apiKey is not None:
            custom["apiKey"] = request.custom.apiKey.strip()
        patch["custom"] = custom
    if request.providers is not None:
        current = read_settings()
        try:
            providers = sanitize_providers(
                [provider.model_dump() for provider in request.providers],
                current.get("providers") or [],
            )
        except ValueError as error:
            return {"ok": False, "error": str(error)}
        patch["providers"] = providers
        selected = str(current.get("model", ""))
        if selected.startswith("provider:"):
            provider_ids = {provider["id"] for provider in providers}
            if selected.split(":", 1)[1] not in provider_ids:
                patch["model"] = ""
    settings = write_settings(patch)
    return {"ok": True, "settings": public_settings(settings)}


@router.get("/sessions")
def sessions() -> dict:
    return {"ok": True, "sessions": store.list_sessions()}


@router.post("/sessions")
def create_session(request: SessionCreate) -> dict:
    session = store.create_session(request.title.strip() or "新对话")
    payload = store.session_payload(session["id"])
    return {"ok": True, **payload}


@router.get("/sessions/{session_id}")
def get_session(session_id: str) -> dict:
    payload = store.session_payload(session_id)
    if payload is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    return {"ok": True, **payload}


@router.patch("/sessions/{session_id}")
def update_session(session_id: str, request: SessionUpdate) -> dict:
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    try:
        session = store.update_session(
            session_id,
            title=request.title,
            approval_mode=request.approvalMode,
            model=request.model,
        )
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    return {"ok": True, "session": {key: value for key, value in (session or {}).items() if key != "workspace"}}


@router.delete("/sessions/{session_id}")
def delete_session(session_id: str) -> dict:
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    store.delete_session(session_id)
    return {"ok": True}


@router.get("/sessions/{session_id}/mesh")
def get_mesh(session_id: str) -> dict:
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    mesh = store.load_mesh(session_id)
    if mesh is None:
        return {"ok": False, "error": "还没有网格"}
    return {"ok": True, **mesh}


@router.post("/sessions/{session_id}/workspace")
async def update_workspace(session_id: str, request: WorkspaceUpdate) -> dict:
    session = store.get_session(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    workspace = session["workspace"]
    source = request.source if request.source is not None else workspace.get("source", "")
    if request.source is not None and len(request.source) > 200_000:
        return {"ok": False, "error": "源码超过 200000 字符"}
    values = {
        str(key): float(value)
        for key, value in (workspace.get("values") or {}).items()
    }
    if request.values is not None:
        values.update({str(key): float(value) for key, value in request.values.items()})
        for name, value in request.values.items():
            try:
                source = params_tool.rewrite_param(source, name, value)
            except ValueError:
                pass
    if request.modelName is not None:
        workspace["modelName"] = request.modelName
    workspace["source"] = source
    workspace["params"] = params_tool.extract_params(source)
    workspace["values"] = values
    store.save_workspace(session_id, workspace)

    if not request.render:
        return {"ok": True, "workspace": store.workspace_payload(session_id, include_mesh=True)}

    runner = ToolRunner(session_id, workspace)
    result = await asyncio.to_thread(runner.render_model)
    return {
        "ok": bool(result.get("ok")),
        "result": result,
        "workspace": store.workspace_payload(session_id, include_mesh=True),
    }


@router.post("/sessions/{session_id}/chat")
async def chat(session_id: str, request: ChatRequest) -> StreamingResponse:
    if store.get_session(session_id) is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    if not request.message.strip():
        raise HTTPException(status_code=400, detail="消息为空")
    return StreamingResponse(
        agent.chat_stream(
            session_id,
            request.message.strip(),
            model_id=request.model,
            approval_mode=request.approvalMode,
        ),
        media_type="text/event-stream",
        headers={
            "cache-control": "no-cache",
            "connection": "keep-alive",
            "x-accel-buffering": "no",
        },
    )


@router.post("/sessions/{session_id}/cancel")
def cancel(session_id: str) -> dict:
    return {"ok": agent.cancel_session(session_id)}


@router.post("/approvals/{call_id}")
def approval(call_id: str, request: ApprovalRequest) -> dict:
    ok = agent.decide_approval(call_id, request.decision)
    return {"ok": ok}
