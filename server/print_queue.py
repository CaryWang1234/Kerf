"""打印队列：参考 XplorePrint 的队列模型，裁剪到桌面单机规模。

状态机 waiting → printing → completed / cancelled / failed；
waiting 可排序、可移除，printing 只能取消；failed 可重试（再次 start）。
落盘沿用 projects 的原子写：崩在写一半时宁可保留旧队列。
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid

import config
from printers import bambu as bambu_printer
from printers import moonraker as moonraker_printer
from projects import _write_atomic
from slicers.runner import gcode_output_dir

KINDS = {"bambu", "moonraker"}
STATUSES = {"waiting", "printing", "completed", "cancelled", "failed"}
MAX_ITEMS = 100

# 单进程单事件循环；所有读写都过这把锁，GET 的状态同步也不例外
_lock = asyncio.Lock()


def _path():
    return config.DATA_DIR / "queue.json"


def _now_ms() -> int:
    return int(time.time() * 1000)


def _load() -> dict:
    path = _path()
    if not path.is_file():
        return {"items": [], "autoAdvance": False}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"items": [], "autoAdvance": False}
    items = payload.get("items") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        items = []
    items = [
        item
        for item in items
        if isinstance(item, dict) and item.get("kind") in KINDS and item.get("status") in STATUSES
    ]
    return {"items": items, "autoAdvance": bool(payload.get("autoAdvance"))}


def _save(state: dict) -> None:
    # 已完结的条目只留最近 MAX_ITEMS 条，waiting/printing 永远不裁
    live = [item for item in state["items"] if item["status"] in {"waiting", "printing"}]
    done = [item for item in state["items"] if item["status"] not in {"waiting", "printing"}]
    state["items"] = live + done[:MAX_ITEMS]
    _write_atomic(
        _path(),
        json.dumps(state, ensure_ascii=False, separators=(",", ":")),
    )


def _gcode_file(filename: str):
    directory = gcode_output_dir().resolve()
    target = (directory / filename).resolve()
    # 与下载端点同一守卫：只许队列引用切片产物目录里的文件
    if target.parent != directory or not target.is_file():
        raise ValueError(f"G-code 不存在：{filename}")
    return target


def _find(state: dict, item_id: str) -> dict:
    for item in state["items"]:
        if item.get("id") == item_id:
            return item
    raise ValueError(f"队列里没有这个任务：{item_id}")


def add_item(kind: str, filename: str) -> dict:
    if kind not in KINDS:
        raise ValueError(f"未知打印机：{kind}")
    _gcode_file(filename)
    state = _load()
    item = {
        "id": uuid.uuid4().hex,
        "kind": kind,
        "filename": filename,
        "status": "waiting",
        "remotePath": None,
        "error": None,
        "createdAt": _now_ms(),
        "updatedAt": _now_ms(),
    }
    # 新任务插到 waiting 段末尾（已完结条目之前），保持「队尾」语义
    index = next(
        (i for i, entry in enumerate(state["items"]) if entry["status"] not in {"waiting", "printing"}),
        len(state["items"]),
    )
    state["items"].insert(index, item)
    _save(state)
    return item


def remove_item(item_id: str) -> None:
    state = _load()
    item = _find(state, item_id)
    if item["status"] == "printing":
        raise ValueError("正在打印的任务不能移除，先取消打印")
    state["items"] = [entry for entry in state["items"] if entry.get("id") != item_id]
    _save(state)


def reorder(ordered_ids: list[str]) -> None:
    state = _load()
    current = [item["id"] for item in state["items"]]
    if sorted(ordered_ids) != sorted(current):
        raise ValueError("排序列表必须与当前队列一一对应")
    by_id = {item["id"]: item for item in state["items"]}
    state["items"] = [by_id[item_id] for item_id in ordered_ids]
    _save(state)


def set_auto_advance(enabled: bool) -> None:
    state = _load()
    state["autoAdvance"] = bool(enabled)
    _save(state)


async def _printer_status(kind: str) -> dict:
    if kind == "bambu":
        return await asyncio.to_thread(bambu_printer.status)
    return await moonraker_printer.moonraker_status()


async def _upload_and_start(kind: str, filename: str, data: bytes) -> dict:
    """上传并开始打印；返回 {"ok": bool, "remotePath"?, "error"?}"""
    if kind == "bambu":
        uploaded = await asyncio.to_thread(bambu_printer.upload, filename, data)
    else:
        uploaded = await moonraker_printer.moonraker_upload(filename, data)
    if not uploaded.get("ok"):
        return {"ok": False, "error": uploaded.get("error") or "上传失败"}
    remote = (
        uploaded.get("remotePath")
        or (uploaded.get("result") or {}).get("remotePath")
        or filename
    )
    if kind == "bambu":
        started = await asyncio.to_thread(bambu_printer.action, "start", remote)
    else:
        started = await moonraker_printer.moonraker_action("start", remote)
    if not started.get("ok"):
        return {"ok": False, "error": started.get("error") or "开始打印失败"}
    return {"ok": True, "remotePath": remote}


async def _start_item(state: dict, item: dict) -> None:
    """把一条 waiting/failed 任务发上打印机；结果写回 item（不落盘，由调用方落）。"""
    busy = any(
        entry["kind"] == item["kind"] and entry["status"] == "printing" and entry["id"] != item["id"]
        for entry in state["items"]
    )
    if busy:
        item["error"] = "该打印机已有任务在打印"
        return
    try:
        data = _gcode_file(item["filename"]).read_bytes()
    except ValueError as error:
        item["status"] = "failed"
        item["error"] = str(error)
        item["updatedAt"] = _now_ms()
        return
    result = await _upload_and_start(item["kind"], item["filename"], data)
    item["updatedAt"] = _now_ms()
    if result["ok"]:
        item["status"] = "printing"
        item["remotePath"] = result["remotePath"]
        item["error"] = None
    else:
        item["status"] = "failed"
        item["error"] = result["error"]


async def start_item(item_id: str) -> dict:
    async with _lock:
        state = _load()
        item = _find(state, item_id)
        if item["status"] not in {"waiting", "failed"}:
            raise ValueError(f"只有等待中或失败的任务可以开始：当前 {item['status']}")
        await _start_item(state, item)
        _save(state)
        return item


async def cancel_item(item_id: str) -> dict:
    async with _lock:
        state = _load()
        item = _find(state, item_id)
        if item["status"] == "printing":
            if item["kind"] == "bambu":
                await asyncio.to_thread(bambu_printer.action, "stop", None)
            else:
                await moonraker_printer.moonraker_action("cancel", None)
        item["status"] = "cancelled"
        item["updatedAt"] = _now_ms()
        _save(state)
        return item


async def _sync_and_advance(state: dict) -> bool:
    """对照打印机真实状态收尾 printing 条目；autoAdvance 时空闲打印机接下一单。"""
    changed = False
    for item in state["items"]:
        if item["status"] != "printing":
            continue
        payload = await _printer_status(item["kind"])
        if not payload.get("ok"):
            continue  # 打印机暂时读不到：不猜结果，保持 printing
        status = payload.get("status") or {}
        if status.get("state") == "idle":
            item["status"] = "completed"
            item["updatedAt"] = _now_ms()
            changed = True
        elif status.get("state") == "error":
            item["status"] = "failed"
            item["error"] = "打印机报告错误"
            item["updatedAt"] = _now_ms()
            changed = True
    if state.get("autoAdvance"):
        for kind in sorted(KINDS):
            if any(entry["kind"] == kind and entry["status"] == "printing" for entry in state["items"]):
                continue
            nxt = next(
                (entry for entry in state["items"] if entry["kind"] == kind and entry["status"] == "waiting"),
                None,
            )
            if nxt is None:
                continue
            payload = await _printer_status(kind)
            if not payload.get("ok") or (payload.get("status") or {}).get("state") != "idle":
                continue
            await _start_item(state, nxt)
            changed = True
    return changed


async def get_queue() -> dict:
    async with _lock:
        state = _load()
        if await _sync_and_advance(state):
            _save(state)
        return state


async def locked_mutation(fn, *args):
    """同步改动的统一入口：拿锁 → 改 → 返回值。"""
    async with _lock:
        return fn(*args)