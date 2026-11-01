from __future__ import annotations

import asyncio
import json
import os
import time
import uuid
from collections.abc import AsyncIterator

import httpx

from ai import store
from ai.config import ModelUnavailable, resolve_model
from ai.tools import CONFIRM_TOOLS, MUTATING_TOOLS, TOOL_META, TOOL_SPECS, ToolRunner

MAX_ROUNDS = 8
# 任务模式要跑完「改源码→渲染→检查→排盘→切片→发送」整条链，8 轮不够用
MAX_TASK_ROUNDS = 16
APPROVAL_TIMEOUT_SECONDS = 900
RUNS: dict[str, dict] = {}
APPROVALS: dict[str, dict] = {}


class ChatError(Exception):
    def __init__(self, message: str, hint: str = "") -> None:
        super().__init__(message)
        self.message = message
        self.hint = hint


def frame(event: dict) -> str:
    return "data: " + json.dumps(event, ensure_ascii=False) + "\n\n"


def _begin_run(session_id: str) -> dict:
    previous = RUNS.get(session_id)
    if previous:
        previous["cancel"].set()
    run = {
        "runId": uuid.uuid4().hex[:10],
        "cancel": asyncio.Event(),
        "startedAt": time.time(),
    }
    RUNS[session_id] = run
    return run


def _end_run(session_id: str, run: dict) -> None:
    if RUNS.get(session_id) is run:
        RUNS.pop(session_id, None)


def cancel_session(session_id: str) -> bool:
    run = RUNS.get(session_id)
    if not run:
        return False
    run["cancel"].set()
    return True


def decide_approval(call_id: str, decision: str) -> bool:
    approval = APPROVALS.get(call_id)
    if not approval:
        return False
    approval["decision"] = "approve" if decision == "approve" else "deny"
    approval["event"].set()
    return True


async def _wait_approval(call_id: str, run: dict) -> str:
    approval = {"event": asyncio.Event(), "decision": ""}
    APPROVALS[call_id] = approval
    wait_task = asyncio.create_task(approval["event"].wait())
    cancel_task = asyncio.create_task(run["cancel"].wait())
    try:
        done, _ = await asyncio.wait(
            {wait_task, cancel_task},
            timeout=APPROVAL_TIMEOUT_SECONDS,
            return_when=asyncio.FIRST_COMPLETED,
        )
        if cancel_task in done or run["cancel"].is_set():
            return "cancelled"
        if wait_task in done:
            return approval["decision"] or "deny"
        return "timeout"
    finally:
        wait_task.cancel()
        cancel_task.cancel()
        APPROVALS.pop(call_id, None)


def workspace_event(session_id: str) -> dict:
    payload = store.workspace_payload(session_id, include_mesh=True)
    return {"type": "workspace.updated", "workspace": payload}


def todos_event(session_id: str) -> dict:
    return {"type": "todo.updated", "todos": store.list_todos(session_id)}


def _printer_lines() -> str:
    lines = []
    lines.append(
        "Bambu SDK 桥接：" + ("已配置" if os.environ.get("BAMBU_SDK_BRIDGE") else "未配置")
    )
    lines.append(
        "Moonraker：" + ("已配置" if os.environ.get("KERF_MOONRAKER_URL") else "未配置")
    )
    return "\n".join(lines)


def _context_lines(context: dict) -> str:
    """把前端上报的工作台快照渲染成提示词片段；只认已知字段，其余忽略。"""
    if not context:
        return "（前端尚未上报快照）"
    lines: list[str] = []
    if context.get("page"):
        origin = context.get("origin")
        lines.append(f"当前页面：{context['page']}" + (f"（来源 {origin}）" if origin else ""))
    if context.get("phase"):
        lines.append(f"页面阶段：{context['phase']}")
    assembly = context.get("assembly")
    if isinstance(assembly, dict):
        detail = f"装配：{assembly.get('name')}，零件 {assembly.get('parts')} / 实例 {assembly.get('instances')}"
        if assembly.get("sizeMm"):
            detail += f"，尺寸 {assembly['sizeMm']} mm"
        if assembly.get("triangles") is not None:
            detail += f"，{assembly['triangles']} 三角面"
        lines.append(detail)
    if context.get("issues"):
        lines.append("可打印性问题：" + "；".join(str(item) for item in context["issues"][:6]))
    if context.get("renderError"):
        lines.append(f"页面最近一次错误：{context['renderError']}")
    params = context.get("params")
    if isinstance(params, list) and params:
        lines.append(
            "页面参数："
            + "，".join(
                f"{item.get('name')}={item.get('value')}" for item in params[:12] if isinstance(item, dict)
            )
        )
    bom = context.get("bom")
    if isinstance(bom, dict):
        for key, label in (("printable", "BOM 需打印"), ("purchased", "BOM 需采购")):
            rows = bom.get(key) or []
            if rows:
                lines.append(
                    label
                    + "："
                    + "；".join(
                        f"{row.get('name')}×{row.get('qty')}" for row in rows[:8] if isinstance(row, dict)
                    )
                )
    slicer = context.get("slicer")
    if isinstance(slicer, dict) and slicer:
        lines.append(
            "切片设置："
            + "，".join(f"{key}={value}" for key, value in slicer.items() if value is not None)
        )
    plate = context.get("plate")
    if isinstance(plate, dict):
        lines.append(f"排盘：{plate.get('count')} 件 / 热床 {plate.get('bedMm')} mm")
    result = context.get("slice")
    if isinstance(result, dict):
        if result.get("ok"):
            lines.append(
                f"切片产物：{result.get('file')}，预计 {result.get('printTime')}"
                + (f"，路径 {result['path']}" if result.get("path") else "")
            )
        else:
            lines.append(f"切片失败：{result.get('error') or '未知原因'}")
    printers = context.get("printers")
    if isinstance(printers, dict) and printers:
        lines.append("打印机：" + "，".join(f"{key}={value}" for key, value in printers.items()))
    return "\n".join(lines) if lines else "（快照已上报，但没有可展示的字段）"


def build_system_prompt(
    session: dict,
    workspace: dict,
    model: dict,
    approval_mode: str,
    task_mode: bool = False,
) -> str:
    params = workspace.get("params") or []
    values = workspace.get("values") or {}
    param_lines = []
    for item in params:
        name = item["name"]
        value = values.get(name, item.get("value"))
        param_lines.append(
            f"- {name} = {value:g}（范围 {item['min']:g}–{item['max']:g}，步长 {item['step']:g}）"
        )
    render = workspace.get("render")
    if render and render.get("ok"):
        render_line = (
            f"最近渲染：{render.get('triangleCount')} 三角面，"
            f"尺寸 {render.get('sizeMm')} mm，manifold={render.get('manifold')}，"
            f"最小壁厚 {render.get('minWallMm')} mm，体积 {render.get('volumeCm3')} cm³"
        )
        issues = render.get("issues") or []
        if issues:
            render_line += "\n可打印性问题：" + "；".join(str(item) for item in issues)
    elif render:
        render_line = f"最近渲染失败：{render.get('error')}"
    else:
        render_line = "尚未渲染。"

    plate = workspace.get("plate")
    plate_line = f"已排盘 {plate.get('count')} 件" if plate else "尚未排盘。"

    task_line = ""
    if task_mode:
        task_line = (
            "\n任务模式（本轮）：这是一个要执行到底的任务，不是一句问答。\n"
            "- 第一动作：用 todo_manage(action=init) 写出 3-6 步计划，按规则 5 的闭环顺序，跳过不适用的步骤。\n"
            "- 每做完一步立刻 todo_manage(action=update)；某步失败就把它的 status 置 blocked，"
            "停下来说明缺什么，不要绕过它继续后面的步骤。\n"
            "- 需要用户决定的环节（切片设置、发送打印）必须等确认，确认前不得声称进入下一步。\n"
            "- 清单里还有非 done 项时，收尾不要写「已完成」。"
        )

    return f"""你是 Kerf 的工程工作台 Agent。Kerf 用 OpenSCAD 建模，输出 mm 单位的三角网格，最终目标是排盘、切片并打印。

当前会话：{session.get('title')}
当前模型：{workspace.get('modelName')}
审批模式：{"手动（改写源码/参数前需用户批准）" if approval_mode == "manual" else "自动"}
{render_line}
{plate_line}
参数：
{chr(10).join(param_lines) if param_lines else "- 无注解参数"}

打印机：
{_printer_lines()}

工作台快照（前端实时上报的页面状态）：
{_context_lines(session.get('context') or {})}
{task_line}

工具使用规则：
1. 修改前先调用 get_workspace 了解源码与参数；只改单个数值优先 set_param，结构性修改用 set_scad_source。
2. 每次修改源码或参数后，工具会自动重渲染；如需确认可再调用 render_model。必须以工具返回的几何数据为准。
3. manifold=false、水密失败或 minWallMm < 0.8 时必须继续修改并重新渲染，不要直接宣布完成。
4. 螺丝等标准件尺寸只能来自 lookup_fastener，禁止凭记忆编造。BOM 数量、体积和料号不得虚构。
5. 从想法到打印的闭环顺序：set_scad_source/set_param → render_model → inspect_model（问题清零为止）→ plan_plate → slice_model → send_to_printer。改切片设置前先 slicer_catalog 取可选项。
6. send_to_printer 是不可逆动作，调用后必须由用户确认；被拒绝、超时或未确认时不得声称已开始打印，也不要用文字代替工具调用说"已发送"。
7. 多步骤任务先用 todo_manage(action=init) 建清单，每完成一步立刻 update 状态；被打断或改方向时重建清单，不要留陈旧条目。
8. 工作台快照描述的是用户此刻看到的界面；快照与工具结果冲突时以工具结果为准，但回答要针对快照里的真实状态，不要假设页面在别处。
9. 回答使用简体中文，简洁、具体；给出关键尺寸和检查结果。不要输出大段源码，除非用户要求。"""


def _history_for_llm(session_id: str) -> list[dict]:
    messages = []
    for message in store.list_messages(session_id)[-24:]:
        role = message["role"]
        if role not in {"user", "assistant"}:
            continue
        content = (message.get("content") or "").strip()
        if not content:
            continue
        messages.append({"role": role, "content": content})
    return messages


def _merge_tool_call(accumulator: dict[int, dict], call: dict) -> None:
    index = int(call.get("index", 0) or 0)
    item = accumulator.setdefault(
        index,
        {"id": "", "type": "function", "function": {"name": "", "arguments": ""}},
    )
    if call.get("id"):
        item["id"] = str(call["id"])
    function = call.get("function") or {}
    if function.get("name"):
        name = str(function["name"])
        if not item["function"]["name"]:
            item["function"]["name"] = name
        elif not item["function"]["name"].endswith(name):
            item["function"]["name"] += name
    if function.get("arguments"):
        item["function"]["arguments"] += str(function["arguments"])


async def _stream_completion(
    model: dict,
    messages: list[dict],
    run: dict,
) -> AsyncIterator[tuple[str, object]]:
    url = model["baseUrl"].rstrip("/") + "/chat/completions"
    headers = {"content-type": "application/json"}
    if model.get("apiKey"):
        headers["authorization"] = f"Bearer {model['apiKey']}"
    payload = {
        "model": model["model"],
        "messages": messages,
        "stream": True,
        "temperature": 0.2,
        "tools": TOOL_SPECS,
    }
    timeout = httpx.Timeout(connect=10.0, read=300.0, write=30.0, pool=10.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("POST", url, json=payload, headers=headers) as response:
                if response.status_code != 200:
                    body = (await response.aread()).decode("utf-8", "replace")
                    hint = "检查模型名与 API Key"
                    if response.status_code == 404:
                        hint = "模型不存在；Ollama 需要先 ollama pull，或检查设置里的模型名"
                    elif response.status_code == 401:
                        hint = "API Key 无效或未填写"
                    yield (
                        "error",
                        ChatError(
                            f"模型返回 HTTP {response.status_code}：{body[:400]}",
                            hint,
                        ),
                    )
                    return

                content_type = response.headers.get("content-type", "")
                if "text/event-stream" not in content_type:
                    body = (await response.aread()).decode("utf-8", "replace")
                    try:
                        data = json.loads(body)
                    except json.JSONDecodeError:
                        yield ("error", ChatError(f"模型返回无法解析：{body[:400]}"))
                        return
                    message = ((data.get("choices") or [{}])[0].get("message") or {})
                    content = message.get("content") or ""
                    if content:
                        yield ("delta", content)
                    reasoning = message.get("reasoning") or message.get("reasoning_content") or ""
                    if reasoning:
                        yield ("reasoning", reasoning)
                    calls = [
                        {
                            "id": call.get("id") or f"call_{uuid.uuid4().hex[:8]}",
                            "type": "function",
                            "function": {
                                "name": (call.get("function") or {}).get("name", ""),
                                "arguments": (call.get("function") or {}).get("arguments", "{}"),
                            },
                        }
                        for call in (message.get("tool_calls") or [])
                    ]
                    yield (
                        "complete",
                        {
                            "content": content,
                            "reasoning": reasoning,
                            "toolCalls": calls,
                            "finishReason": (data.get("choices") or [{}])[0].get("finish_reason"),
                        },
                    )
                    return

                accumulator: dict[int, dict] = {}
                content_parts: list[str] = []
                reasoning_parts: list[str] = []
                finish_reason = ""
                async for line in response.aiter_lines():
                    if run["cancel"].is_set():
                        yield ("cancelled", None)
                        return
                    if not line or not line.startswith("data:"):
                        continue
                    raw = line[5:].strip()
                    if raw == "[DONE]":
                        break
                    try:
                        data = json.loads(raw)
                    except json.JSONDecodeError:
                        continue
                    if data.get("error"):
                        error = data["error"]
                        message = error.get("message") if isinstance(error, dict) else str(error)
                        yield ("error", ChatError(f"模型流错误：{message}"))
                        return
                    choice = (data.get("choices") or [{}])[0]
                    delta = choice.get("delta") or {}
                    text = delta.get("content")
                    if text:
                        content_parts.append(text)
                        yield ("delta", text)
                    reasoning = delta.get("reasoning") or delta.get("reasoning_content")
                    if reasoning:
                        reasoning_parts.append(reasoning)
                        yield ("reasoning", reasoning)
                    for call in delta.get("tool_calls") or []:
                        _merge_tool_call(accumulator, call)
                    if choice.get("finish_reason"):
                        finish_reason = str(choice["finish_reason"])

                calls = []
                for index in sorted(accumulator):
                    item = accumulator[index]
                    if not item["id"]:
                        item["id"] = f"call_{uuid.uuid4().hex[:8]}"
                    if not item["function"]["arguments"]:
                        item["function"]["arguments"] = "{}"
                    calls.append(item)
                yield (
                    "complete",
                    {
                        "content": "".join(content_parts),
                        "reasoning": "".join(reasoning_parts),
                        "toolCalls": calls,
                        "finishReason": finish_reason,
                    },
                )
    except httpx.TimeoutException:
        yield ("error", ChatError("模型请求超时", "检查端点是否在线，或换一个更快的模型"))
    except httpx.HTTPError as error:
        yield ("error", ChatError(f"无法连接模型端点：{error}", "检查设置里的 Base URL"))
    except asyncio.CancelledError:
        raise


def _parse_arguments(raw: str) -> tuple[dict, str]:
    if not raw or not raw.strip():
        return {}, ""
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as error:
        return {}, f"工具参数不是合法 JSON：{error}"
    if not isinstance(value, dict):
        return {}, "工具参数必须是 JSON 对象"
    return value, ""


def _tool_card(call: dict, round_index: int) -> dict:
    name = call["function"]["name"]
    arguments, error = _parse_arguments(call["function"].get("arguments", "{}"))
    meta = TOOL_META.get(name, {"label": name, "group": "tool"})
    return {
        "id": uuid.uuid4().hex[:10],
        "toolCallId": call.get("id", ""),
        "name": name,
        "label": meta["label"],
        "group": meta["group"],
        "round": round_index,
        "arguments": arguments,
        "argumentsRaw": call["function"].get("arguments", "{}"),
        "argumentError": error,
        "status": "pending",
    }


def _result_summary(result: dict) -> str:
    if not result.get("ok"):
        return str(result.get("error") or "执行失败")
    if result.get("render"):
        render = result["render"]
        size = "×".join(f"{value:g}" for value in (render.get("sizeMm") or []))
        return f"{size} mm · {render.get('triangleCount')} TRI · 壁厚 {render.get('minWallMm')} mm"
    if result.get("plate"):
        return f"{result['plate'].get('count')} 件 · 间距 {result['plate'].get('spacingMm')} mm"
    if result.get("todos") is not None:
        return f"清单 {len(result['todos'])} 项"
    if result.get("report"):
        report = result["report"]
        return f"manifold={report.get('manifold')} · 壁厚 {report.get('minWallMm')} mm"
    if "status" in result:
        status = result.get("status")
        return str(status) if status else str(result.get("error") or "已读取")
    return str(result.get("note") or "完成")


async def chat_stream(
    session_id: str,
    message: str,
    model_id: str | None = None,
    approval_mode: str | None = None,
    task_mode: bool = False,
) -> AsyncIterator[str]:
    run = _begin_run(session_id)
    assistant_text_parts: list[str] = []
    cards: list[dict] = []
    final_reason = "completed"
    session = store.get_session(session_id)
    try:
        yield frame({"type": "run.started", "runId": run["runId"], "sessionId": session_id})
        if session is None:
            yield frame({"type": "error", "message": "会话不存在", "hint": ""})
            yield frame({"type": "run.finished", "reason": "error"})
            return

        workspace = session["workspace"]
        # 任务模式=多步自动执行整条闭环，逐步确认才守得住「不可逆动作需人确认」这条红线
        mode = "manual" if task_mode else (approval_mode or session.get("approvalMode") or "auto")
        if mode not in {"auto", "manual"}:
            mode = "auto"
        store.update_session(session_id, approval_mode=mode)
        try:
            model = await resolve_model(model_id or session.get("model") or None)
        except ModelUnavailable as error:
            yield frame({"type": "error", "message": error.message, "hint": error.hint})
            yield frame({"type": "run.finished", "reason": "error"})
            return
        if model_id:
            store.update_session(session_id, model=model["id"])

        store.touch_title(session_id, message)
        user_message = store.append_message(session_id, "user", message)
        yield frame({"type": "message.created", "message": user_message})

        system_prompt = build_system_prompt(session, workspace, model, mode, task_mode)
        llm_messages = [{"role": "system", "content": system_prompt}] + _history_for_llm(session_id)
        runner = ToolRunner(session_id, workspace)
        max_rounds = MAX_TASK_ROUNDS if task_mode else MAX_ROUNDS

        for round_index in range(1, max_rounds + 1):
            if run["cancel"].is_set():
                final_reason = "cancelled"
                break
            yield frame({"type": "round.started", "round": round_index})
            round_text = ""
            completion = None
            async for kind, payload in _stream_completion(model, llm_messages, run):
                if kind == "delta":
                    round_text += str(payload)
                    yield frame({"type": "message.delta", "delta": str(payload), "round": round_index})
                elif kind == "reasoning":
                    yield frame(
                        {
                            "type": "message.delta",
                            "delta": "",
                            "reasoning": str(payload),
                            "round": round_index,
                        }
                    )
                elif kind == "error":
                    error = payload if isinstance(payload, ChatError) else ChatError(str(payload))
                    yield frame({"type": "error", "message": error.message, "hint": error.hint})
                    final_reason = "error"
                    break
                elif kind == "cancelled":
                    final_reason = "cancelled"
                    break
                elif kind == "complete":
                    completion = payload
            if final_reason in {"error", "cancelled"}:
                break
            if completion is None:
                final_reason = "error"
                yield frame({"type": "error", "message": "模型没有返回结果", "hint": ""})
                break

            assistant_text_parts.append(round_text)
            calls = completion.get("toolCalls") or []
            assistant_entry: dict = {"role": "assistant", "content": completion.get("content") or None}
            if calls:
                assistant_entry["tool_calls"] = calls
            llm_messages.append(assistant_entry)
            if not calls:
                final_reason = "completed"
                break

            for call in calls:
                if run["cancel"].is_set():
                    final_reason = "cancelled"
                    break
                card = _tool_card(call, round_index)
                cards.append(card)
                name = card["name"]
                arguments = card["arguments"]
                if card["argumentError"]:
                    card["status"] = "error"
                    card["result"] = {
                        "ok": False,
                        "stage": "tool",
                        "error": card["argumentError"],
                        "summary": card["argumentError"],
                    }
                    yield frame({"type": "tool.finished", "call": card})
                    llm_messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": card["toolCallId"],
                            "content": json.dumps(card["result"], ensure_ascii=False),
                        }
                    )
                    continue

                # 不可逆动作无条件确认；其余改写类动作只在手动模式下确认
                needs_approval = name in CONFIRM_TOOLS or (
                    mode == "manual" and name in MUTATING_TOOLS
                )
                if needs_approval:
                    card["status"] = "pending"
                    yield frame({"type": "tool.pending", "call": card})
                    decision = await _wait_approval(card["id"], run)
                    if decision == "cancelled":
                        final_reason = "cancelled"
                        card["status"] = "cancelled"
                        card["result"] = {"ok": False, "error": "已取消", "summary": "已取消"}
                        yield frame({"type": "tool.finished", "call": card})
                        break
                    if decision != "approve":
                        card["status"] = "denied"
                        card["result"] = {
                            "ok": False,
                            "stage": "approval",
                            "error": "用户拒绝执行" if decision == "deny" else "审批超时",
                            "summary": "用户拒绝执行" if decision == "deny" else "审批超时",
                        }
                        yield frame({"type": "tool.finished", "call": card})
                        llm_messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": card["toolCallId"],
                                "content": json.dumps(card["result"], ensure_ascii=False),
                            }
                        )
                        continue

                card["status"] = "running"
                yield frame({"type": "tool.started", "call": card})
                result = await runner.execute(name, arguments)
                card["status"] = "ok" if result.get("ok") else "error"
                card["result"] = result
                card["summary"] = _result_summary(result)
                yield frame({"type": "tool.finished", "call": card})
                llm_messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": card["toolCallId"],
                        "content": json.dumps(result, ensure_ascii=False),
                    }
                )
                if runner.changed:
                    runner.changed = False
                    yield frame(workspace_event(session_id))
                if runner.todos_changed:
                    runner.todos_changed = False
                    yield frame(todos_event(session_id))

            if final_reason == "cancelled":
                break
        else:
            final_reason = "max_rounds"

        if final_reason == "max_rounds":
            yield frame(
                {
                    "type": "notice",
                    "message": f"已达到 {max_rounds} 轮工具循环上限，可以继续发消息推进。",
                }
            )

        content = "\n\n".join(part.strip() for part in assistant_text_parts if part.strip())
        if not content and cards:
            content = f"已执行 {len(cards)} 个工具调用。"
        if not content:
            content = "没有生成回复。"
        assistant_message = store.append_message(
            session_id,
            "assistant",
            content,
            tool_calls=cards,
        )
        final_workspace = store.workspace_payload(session_id, include_mesh=True)
        final_todos = store.list_todos(session_id)
        yield frame(
            {
                "type": "message.completed",
                "message": assistant_message,
                "workspace": final_workspace,
                "todos": final_todos,
                "reason": final_reason,
            }
        )
        yield frame({"type": "todo.updated", "todos": final_todos})
        yield frame({"type": "run.finished", "reason": final_reason})
    except asyncio.CancelledError:
        raise
    except Exception as error:
        yield frame(
            {
                "type": "error",
                "message": f"{type(error).__name__}: {error}",
                "hint": "检查 sidecar 日志",
            }
        )
        yield frame({"type": "run.finished", "reason": "error"})
    finally:
        for card in cards:
            APPROVALS.pop(card.get("id", ""), None)
        _end_run(session_id, run)
