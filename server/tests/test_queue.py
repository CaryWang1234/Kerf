from __future__ import annotations

import asyncio
import json

import config
import main
import print_queue
import pytest


@pytest.fixture
def queue_env(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path / "data")
    gcode = tmp_path / "gcode"
    gcode.mkdir()
    (gcode / "job.gcode").write_text("; kerf gcode", encoding="utf-8")
    (gcode / "other.gcode").write_text("; other", encoding="utf-8")
    monkeypatch.setenv("KERF_GCODE_DIR", str(gcode))
    # 模块锁绑定首个事件循环；pytest-asyncio 每个测试一个新循环，这里逐个重置
    monkeypatch.setattr(print_queue, "_lock", asyncio.Lock())
    return gcode


@pytest.fixture
def fake_printer(monkeypatch):
    calls = {"upload": [], "action": [], "state": "idle", "upload_ok": True}

    def upload(name, data):
        calls["upload"].append(name)
        if not calls["upload_ok"]:
            return {"ok": False, "error": "上传被拒绝"}
        return {"ok": True, "result": {"remotePath": f"remote/{name}"}}

    def action(name, remote_path=None):
        calls["action"].append((name, remote_path))
        return {"ok": True}

    def status():
        return {"ok": True, "status": {"state": calls["state"]}}

    monkeypatch.setattr(print_queue.bambu_printer, "upload", upload)
    monkeypatch.setattr(print_queue.bambu_printer, "action", action)
    monkeypatch.setattr(print_queue.bambu_printer, "status", status)
    return calls


async def test_add_and_list(queue_env):
    payload = await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode"))
    assert payload["ok"]
    item = payload["item"]
    assert item["status"] == "waiting"
    assert item["kind"] == "bambu"
    listed = await main.queue_list()
    assert [entry["id"] for entry in listed["items"]] == [item["id"]]
    assert listed["autoAdvance"] is False
    # 原子落盘：重启（重新读文件）后还在
    saved = json.loads((config.DATA_DIR / "queue.json").read_text(encoding="utf-8"))
    assert saved["items"][0]["filename"] == "job.gcode"


async def test_add_rejects_unknown_kind_missing_file_and_traversal(queue_env):
    assert not (await main.queue_add(main.QueueAddRequest(kind="prusa", filename="job.gcode")))["ok"]
    assert not (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="nope.gcode")))["ok"]
    (queue_env.parent / "secret.gcode").write_text("secret", encoding="utf-8")
    payload = await main.queue_add(main.QueueAddRequest(kind="bambu", filename="../secret.gcode"))
    assert not payload["ok"]
    assert (await main.queue_list())["items"] == []


async def test_reorder_and_remove(queue_env):
    first = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode")))["item"]
    second = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="other.gcode")))["item"]
    assert (await main.queue_reorder(main.QueueReorderRequest(orderedIds=[second["id"], first["id"]])))["ok"]
    assert [item["id"] for item in (await main.queue_list())["items"]] == [second["id"], first["id"]]
    bad = await main.queue_reorder(main.QueueReorderRequest(orderedIds=[first["id"]]))
    assert not bad["ok"]
    assert (await main.queue_remove(first["id"]))["ok"]
    assert [item["id"] for item in (await main.queue_list())["items"]] == [second["id"]]


async def test_start_uploads_then_starts(queue_env, fake_printer):
    item = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode")))["item"]
    payload = await main.queue_start(item["id"])
    assert payload["ok"]
    assert payload["item"]["status"] == "printing"
    assert payload["item"]["remotePath"] == "remote/job.gcode"
    assert fake_printer["upload"] == ["job.gcode"]
    assert fake_printer["action"] == [("start", "remote/job.gcode")]


async def test_start_failure_marks_failed_and_retry_works(queue_env, fake_printer):
    item = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode")))["item"]
    fake_printer["upload_ok"] = False
    payload = await main.queue_start(item["id"])
    assert not payload["ok"]
    assert payload["item"]["status"] == "failed"
    assert payload["item"]["error"] == "上传被拒绝"
    fake_printer["upload_ok"] = True
    retry = await main.queue_start(item["id"])
    assert retry["ok"]
    assert retry["item"]["status"] == "printing"


async def test_start_blocked_while_same_printer_busy(queue_env, fake_printer):
    first = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode")))["item"]
    second = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="other.gcode")))["item"]
    assert (await main.queue_start(first["id"]))["ok"]
    payload = await main.queue_start(second["id"])
    assert not payload["ok"]
    assert payload["item"]["status"] == "waiting"
    assert payload["item"]["error"] == "该打印机已有任务在打印"


async def test_remove_printing_is_blocked(queue_env, fake_printer):
    item = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode")))["item"]
    await main.queue_start(item["id"])
    payload = await main.queue_remove(item["id"])
    assert not payload["ok"]
    assert "先取消" in payload["error"]


async def test_sync_completes_finished_and_fails_errored(queue_env, fake_printer):
    item = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode")))["item"]
    await main.queue_start(item["id"])
    fake_printer["state"] = "idle"
    listed = await main.queue_list()
    assert listed["items"][0]["status"] == "completed"

    other = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="other.gcode")))["item"]
    await main.queue_start(other["id"])
    fake_printer["state"] = "error"
    listed = await main.queue_list()
    failed = next(entry for entry in listed["items"] if entry["id"] == other["id"])
    assert failed["status"] == "failed"


async def test_auto_advance_starts_next_when_idle(queue_env, fake_printer):
    item = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode")))["item"]
    # 默认关：空闲也不自动开始
    listed = await main.queue_list()
    assert listed["items"][0]["status"] == "waiting"
    assert fake_printer["upload"] == []
    await main.queue_auto_advance(main.QueueAutoAdvanceRequest(enabled=True))
    listed = await main.queue_list()
    assert listed["autoAdvance"] is True
    assert listed["items"][0]["status"] == "printing"
    # 打印完成后自动接下一单
    second = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="other.gcode")))["item"]
    fake_printer["state"] = "idle"
    listed = await main.queue_list()
    by_id = {entry["id"]: entry for entry in listed["items"]}
    assert by_id[item["id"]]["status"] == "completed"
    assert by_id[second["id"]]["status"] == "printing"


async def test_cancel_printing_sends_stop(queue_env, fake_printer):
    item = (await main.queue_add(main.QueueAddRequest(kind="bambu", filename="job.gcode")))["item"]
    await main.queue_start(item["id"])
    payload = await main.queue_cancel(item["id"])
    assert payload["ok"]
    assert payload["item"]["status"] == "cancelled"
    assert ("stop", None) in fake_printer["action"]
    # 已取消的任务可以移除
    assert (await main.queue_remove(item["id"]))["ok"]