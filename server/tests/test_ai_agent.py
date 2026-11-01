from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from ai import agent, store

FAKE_MODEL = {
    "id": "fake",
    "label": "模拟模型",
    "provider": "fake",
    "baseUrl": "http://mock.local/v1",
    "model": "fake-model",
    "available": True,
    "needsKey": False,
    "hasKey": True,
    "apiKey": "",
}


@pytest.fixture()
def isolated_store(tmp_path, monkeypatch):
    """把会话库和网格缓存指向临时目录，避免污染 server/data。"""
    monkeypatch.setattr(store, "DB_PATH", tmp_path / "kerf_ai.db")
    monkeypatch.setattr(store, "MESH_DIR", tmp_path / "meshes")
    monkeypatch.setattr(store, "ensure_dirs", lambda: None)
    store.init_db()
    return tmp_path


@pytest.fixture()
def session(isolated_store):
    return store.create_session()


@pytest.fixture()
def fake_model(monkeypatch):
    async def resolve(model_id: str | None = None) -> dict:
        return dict(FAKE_MODEL)

    monkeypatch.setattr(agent, "resolve_model", resolve)
    return dict(FAKE_MODEL)


def completion(content: str = "", tool_calls: list[dict] | None = None, reasoning: str = "") -> dict:
    return {
        "content": content,
        "reasoning": reasoning,
        "toolCalls": tool_calls or [],
        "finishReason": "tool_calls" if tool_calls else "stop",
    }


def tool_call(name: str, arguments: dict | str, call_id: str = "call_1") -> dict:
    raw = arguments if isinstance(arguments, str) else json.dumps(arguments, ensure_ascii=False)
    return {"id": call_id, "type": "function", "function": {"name": name, "arguments": raw}}


def script_completions(monkeypatch, *completions: dict) -> list[list[dict]]:
    """按顺序返回预设 completion，并记录每轮收到的消息列表。"""
    seen: list[list[dict]] = []
    state = {"index": 0}

    async def stream(model, messages, run):
        seen.append([json.loads(json.dumps(message)) for message in messages])
        index = min(state["index"], len(completions) - 1)
        state["index"] += 1
        payload = completions[index]
        if payload["reasoning"]:
            yield ("reasoning", payload["reasoning"])
        if payload["content"]:
            yield ("delta", payload["content"])
        yield ("complete", payload)

    monkeypatch.setattr(agent, "_stream_completion", stream)
    return seen


async def run_chat(session_id: str, message: str = "你好", **kwargs) -> list[dict]:
    frames: list[dict] = []
    async for raw in agent.chat_stream(session_id, message, **kwargs):
        assert raw.startswith("data: ")
        frames.append(json.loads(raw[len("data: ") :].strip()))
    return frames


def events(frames: list[dict], kind: str) -> list[dict]:
    return [frame for frame in frames if frame.get("type") == kind]


async def test_text_only_reply(session, fake_model, monkeypatch):
    script_completions(monkeypatch, completion("模型已就绪。"))

    frames = await run_chat(session["id"])

    assert [frame["type"] for frame in frames[:3]] == [
        "run.started",
        "message.created",
        "round.started",
    ]
    delta = "".join(frame["delta"] for frame in events(frames, "message.delta"))
    assert delta == "模型已就绪。"
    assert events(frames, "message.completed")[0]["message"]["content"] == "模型已就绪。"
    assert events(frames, "run.finished")[0]["reason"] == "completed"
    assert [message["role"] for message in store.list_messages(session["id"])] == [
        "user",
        "assistant",
    ]
    assert store.get_session(session["id"])["title"] == "你好"


async def test_read_tool_round_trip(session, fake_model, monkeypatch):
    seen = script_completions(
        monkeypatch,
        completion(tool_calls=[tool_call("get_workspace", {})]),
        completion("已读取工作区。"),
    )

    frames = await run_chat(session["id"])

    started = events(frames, "tool.started")
    finished = events(frames, "tool.finished")
    assert [frame["call"]["name"] for frame in started] == ["get_workspace"]
    assert finished[0]["call"]["status"] == "ok"
    assert finished[0]["call"]["result"]["modelName"] == "phone-holder.scad"
    assert events(frames, "run.finished")[0]["reason"] == "completed"

    assert len(seen) == 2
    tool_messages = [message for message in seen[1] if message.get("role") == "tool"]
    assert tool_messages[-1]["tool_call_id"] == "call_1"
    assert json.loads(tool_messages[-1]["content"])["ok"] is True


async def test_invalid_tool_arguments_are_reported_back(session, fake_model, monkeypatch):
    seen = script_completions(
        monkeypatch,
        completion(tool_calls=[tool_call("get_workspace", '{"broken"')]),
        completion("参数格式错误，稍后重试。"),
    )

    frames = await run_chat(session["id"])

    finished = events(frames, "tool.finished")[0]
    assert finished["call"]["status"] == "error"
    assert "不是合法 JSON" in finished["call"]["argumentError"]
    assert finished["call"]["result"]["stage"] == "tool"
    assert events(frames, "run.finished")[0]["reason"] == "completed"

    tool_messages = [message for message in seen[1] if message.get("role") == "tool"]
    assert json.loads(tool_messages[-1]["content"])["ok"] is False


async def test_manual_denial_skips_mutation(session, fake_model, monkeypatch):
    async def deny(call_id: str, run) -> str:
        return "deny"

    monkeypatch.setattr(agent, "_wait_approval", deny)

    executed = {"set_param": False}

    def fail_set_param(self, name: str, value: float) -> dict:
        executed["set_param"] = True
        raise AssertionError("用户拒绝后不应执行修改工具")

    monkeypatch.setattr(agent.ToolRunner, "set_param", fail_set_param)
    seen = script_completions(
        monkeypatch,
        completion(tool_calls=[tool_call("set_param", {"name": "pipeDiaMm", "value": 25})]),
        completion("已取消修改。"),
    )

    frames = await run_chat(session["id"], approval_mode="manual")

    assert events(frames, "tool.pending")
    finished = events(frames, "tool.finished")[0]
    assert finished["call"]["status"] == "denied"
    assert "用户拒绝" in finished["call"]["result"]["error"]
    assert executed["set_param"] is False
    tool_messages = [message for message in seen[1] if message.get("role") == "tool"]
    assert json.loads(tool_messages[-1]["content"])["stage"] == "approval"


async def test_manual_approval_executes_and_pushes_workspace(session, fake_model, monkeypatch):
    async def approve(call_id: str, run) -> str:
        return "approve"

    monkeypatch.setattr(agent, "_wait_approval", approve)

    def fake_set_param(self, name: str, value: float) -> dict:
        self.changed = True
        return {
            "ok": True,
            "render": {"sizeMm": [10, 10, 10], "triangleCount": 12, "minWallMm": 2.5},
            "values": {name: value},
        }

    monkeypatch.setattr(agent.ToolRunner, "set_param", fake_set_param)
    script_completions(
        monkeypatch,
        completion(tool_calls=[tool_call("set_param", {"name": "pipeDiaMm", "value": 25})]),
        completion("直径已改为 25 mm。"),
    )

    frames = await run_chat(session["id"], approval_mode="manual")

    assert events(frames, "tool.pending")
    finished = events(frames, "tool.finished")[0]
    assert finished["call"]["status"] == "ok"
    assert events(frames, "workspace.updated")
    assert events(frames, "run.finished")[0]["reason"] == "completed"


async def test_irreversible_tool_needs_approval_even_in_auto(session, fake_model, monkeypatch):
    """不可逆动作无条件确认：auto 模式也要弹审批，拒绝后不许执行（CLAUDE.md §8.5）。"""

    async def deny(call_id: str, run) -> str:
        return "deny"

    monkeypatch.setattr(agent, "_wait_approval", deny)

    executed = {"send": False}

    async def fake_send(self, kind: str, gcodePath: str | None = None) -> dict:
        executed["send"] = True
        return {"ok": True}

    monkeypatch.setattr(agent.ToolRunner, "send_to_printer", fake_send)
    script_completions(
        monkeypatch,
        completion(tool_calls=[tool_call("send_to_printer", {"kind": "bambu"})]),
        completion("已取消发送。"),
    )

    frames = await run_chat(session["id"], approval_mode="auto")

    assert events(frames, "tool.pending"), "auto 模式下不可逆动作也应进入待审批"
    finished = events(frames, "tool.finished")[0]
    assert finished["call"]["status"] == "denied"
    assert executed["send"] is False


async def test_cancel_stops_the_run(session, fake_model, monkeypatch):
    async def stream(model, messages, run):
        agent.cancel_session(session["id"])
        yield ("cancelled", None)

    monkeypatch.setattr(agent, "_stream_completion", stream)

    frames = await run_chat(session["id"])

    assert events(frames, "run.finished")[0]["reason"] == "cancelled"
    completed = events(frames, "message.completed")[0]
    assert completed["reason"] == "cancelled"
    assert completed["message"]["content"] == "没有生成回复。"


async def test_model_error_is_surfaced(session, fake_model, monkeypatch):
    async def stream(model, messages, run):
        yield ("error", agent.ChatError("模型返回 HTTP 500", "检查模型端点"))

    monkeypatch.setattr(agent, "_stream_completion", stream)

    frames = await run_chat(session["id"])

    error = events(frames, "error")[0]
    assert error["message"] == "模型返回 HTTP 500"
    assert error["hint"] == "检查模型端点"
    assert events(frames, "run.finished")[0]["reason"] == "error"


def sse_body(chunks: list[dict]) -> bytes:
    lines = "".join(
        f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks
    )
    return (lines + "data: [DONE]\n\n").encode("utf-8")


async def test_stream_completion_parses_openai_sse(monkeypatch):
    chunks = [
        {"choices": [{"delta": {"reasoning_content": "先读取", "role": "assistant"}}]},
        {"choices": [{"delta": {"content": "我来"}}]},
        {"choices": [{"delta": {"content": "处理"}}]},
        {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call_a",
                                "type": "function",
                                "function": {"name": "get_workspace"},
                            }
                        ]
                    }
                }
            ]
        },
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": '{"a":'}}]}}]},
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": "1}"}}]}}]},
        {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
    ]
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["payload"] = json.loads(request.content)
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream; charset=utf-8"},
            content=sse_body(chunks),
        )

    original_client = httpx.AsyncClient

    def client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return original_client(*args, **kwargs)

    monkeypatch.setattr(agent.httpx, "AsyncClient", client_factory)

    run = {"cancel": asyncio.Event()}
    received = [
        item
        async for item in agent._stream_completion(
            dict(FAKE_MODEL), [{"role": "user", "content": "hi"}], run
        )
    ]

    kinds = [kind for kind, _ in received]
    assert kinds == ["reasoning", "delta", "delta", "complete"]
    complete = received[-1][1]
    assert complete["content"] == "我来处理"
    assert complete["reasoning"] == "先读取"
    assert complete["finishReason"] == "tool_calls"
    assert complete["toolCalls"] == [
        {
            "id": "call_a",
            "type": "function",
            "function": {"name": "get_workspace", "arguments": '{"a":1}'},
        }
    ]
    assert captured["url"] == "http://mock.local/v1/chat/completions"
    assert captured["payload"]["model"] == "fake-model"
    assert captured["payload"]["stream"] is True
    assert captured["payload"]["tools"] == agent.TOOL_SPECS


async def test_stream_completion_accepts_non_stream_json(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "application/json"},
            json={
                "choices": [
                    {
                        "message": {
                            "content": "非流式回复",
                            "reasoning": "因为端点不支持 SSE",
                            "tool_calls": [
                                {
                                    "id": "call_json",
                                    "function": {"name": "render_model", "arguments": "{}"},
                                }
                            ],
                        },
                        "finish_reason": "stop",
                    }
                ]
            },
        )

    original_client = httpx.AsyncClient

    def client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return original_client(*args, **kwargs)

    monkeypatch.setattr(agent.httpx, "AsyncClient", client_factory)

    run = {"cancel": asyncio.Event()}
    received = [
        item
        async for item in agent._stream_completion(
            dict(FAKE_MODEL), [{"role": "user", "content": "hi"}], run
        )
    ]

    assert [kind for kind, _ in received] == ["delta", "reasoning", "complete"]
    complete = received[-1][1]
    assert complete["content"] == "非流式回复"
    assert complete["toolCalls"][0]["id"] == "call_json"
    assert complete["toolCalls"][0]["function"]["name"] == "render_model"


async def test_stream_completion_maps_http_errors(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"error": {"message": "model not found"}})

    original_client = httpx.AsyncClient

    def client_factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return original_client(*args, **kwargs)

    monkeypatch.setattr(agent.httpx, "AsyncClient", client_factory)

    run = {"cancel": asyncio.Event()}
    received = [
        item
        async for item in agent._stream_completion(
            dict(FAKE_MODEL), [{"role": "user", "content": "hi"}], run
        )
    ]

    assert received[0][0] == "error"
    error = received[0][1]
    assert "HTTP 404" in error.message
    assert "Ollama" in error.hint


async def test_task_mode_forces_stepwise_approval(session, fake_model, monkeypatch):
    """任务模式跑的是整条闭环：即使前端传 auto，改写动作也要逐步确认。"""

    async def deny(call_id: str, run) -> str:
        return "deny"

    monkeypatch.setattr(agent, "_wait_approval", deny)
    executed = {"set_param": False}

    def fake_set_param(self, name: str, value: float) -> dict:
        executed["set_param"] = True
        return {"ok": True}

    monkeypatch.setattr(agent.ToolRunner, "set_param", fake_set_param)
    script_completions(
        monkeypatch,
        completion(tool_calls=[tool_call("set_param", {"name": "wall", "value": 3})]),
        completion("已停止。"),
    )

    frames = await run_chat(session["id"], approval_mode="auto", task_mode=True)

    assert events(frames, "tool.pending"), "任务模式下改写动作应进入待审批"
    assert events(frames, "tool.finished")[0]["call"]["status"] == "denied"
    assert executed["set_param"] is False


async def test_task_mode_prompt_asks_for_a_plan_first(session, fake_model, monkeypatch):
    """任务模式不是换个说法：system prompt 里必须带上「先列计划、逐步执行、停在确认」的约束。"""
    seen = script_completions(monkeypatch, completion("好的。"))
    frames = await run_chat(session["id"], task_mode=True)

    assert events(frames, "run.finished")
    system_prompt = seen[0][0]["content"]
    assert seen[0][0]["role"] == "system"
    assert "任务模式" in system_prompt
    assert "todo_manage(action=init)" in system_prompt


async def test_plain_run_has_no_task_brief(session, fake_model, monkeypatch):
    seen = script_completions(monkeypatch, completion("好的。"))
    await run_chat(session["id"])

    assert "任务模式" not in seen[0][0]["content"]


def test_snapshot_slice_path_reaches_the_prompt():
    """打印页切完的产物靠快照里的路径交给 send_to_printer，缺了路径闭环就断了。"""
    lines = agent._context_lines(
        {
            "slice": {
                "ok": True,
                "file": "holder.gcode",
                "printTime": "1h20m",
                "path": "C:/kerf/gcode/holder.gcode",
            }
        }
    )
    assert "holder.gcode" in lines
    assert "C:/kerf/gcode/holder.gcode" in lines
