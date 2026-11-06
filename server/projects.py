"""项目存储：每项目一个 JSON，外加一份「最近项目」索引。

页面不再各自灌示例兜底——刷新或重启后回到上次的项目，靠的就是这里。
写入走临时文件 + replace：崩在写一半时宁可保留旧的整个项目，也不要半个。
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

import config

SCHEMA = 1
MAX_PROJECTS = 30
MAX_BYTES = 200 * 1024 * 1024
DEFAULT_NAME = "未命名项目"
ORIGINS = {"import", "model", "demo"}

_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _root() -> Path:
    return config.DATA_DIR / "projects"


def _index_path() -> Path:
    return _root() / "index.json"


def _project_path(project_id: str) -> Path:
    if not _ID.match(project_id or ""):
        raise ValueError("项目 id 只能包含字母、数字、下划线和连字符")
    return _root() / f"{project_id}.json"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def _dump(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def _read_index() -> list[dict]:
    path = _index_path()
    if not path.is_file():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    entries = payload.get("projects") if isinstance(payload, dict) else None
    return [entry for entry in entries if isinstance(entry, dict)] if isinstance(entries, list) else []


def _entry_has_file(entry: dict) -> bool:
    try:
        return _project_path(str(entry["id"])).is_file()
    except (KeyError, ValueError):
        return False


def list_projects() -> list[dict]:
    """索引里只留磁盘上真实存在的项目，删掉文件后不会再出现在最近列表。"""
    return [entry for entry in _read_index() if _entry_has_file(entry)]


def save_project(project: dict) -> dict:
    if not isinstance(project, dict):
        raise ValueError("项目数据必须是对象")
    project_id = str(project.get("id") or "")
    path = _project_path(project_id)

    name = str(project.get("name") or "").strip()[:80] or DEFAULT_NAME
    origin = project.get("origin") if project.get("origin") in ORIGINS else None
    data = project.get("data") if isinstance(project.get("data"), dict) else {}
    record = {
        "schema": SCHEMA,
        "id": project_id,
        "name": name,
        "origin": origin,
        "updatedAt": _now(),
        "data": data,
    }
    text = _dump(record)
    size = len(text.encode("utf-8"))
    if size > MAX_BYTES:
        raise ValueError(f"项目数据过大（{size / 1048576:.1f} MB）")

    _write_atomic(path, text)

    entry = {
        "id": project_id,
        "name": name,
        "origin": origin,
        "updatedAt": record["updatedAt"],
        "hasAssembly": bool(data.get("assembly")),
        "hasScad": bool(data.get("scad")),
    }
    entries = [item for item in _read_index() if item.get("id") != project_id]
    entries.insert(0, entry)
    entries = [item for item in entries if _entry_has_file(item)][:MAX_PROJECTS]
    _write_atomic(_index_path(), _dump({"schema": SCHEMA, "projects": entries}))
    return entry


def load_project(project_id: str) -> dict | None:
    path = _project_path(project_id)
    if not path.is_file():
        return None
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return record if isinstance(record, dict) else None


def last_project() -> dict | None:
    for entry in list_projects():
        record = load_project(str(entry["id"]))
        if record is not None:
            return record
    return None


def delete_project(project_id: str) -> bool:
    path = _project_path(project_id)
    existed = path.is_file()
    if existed:
        path.unlink()
    index = _read_index()
    entries = [item for item in index if item.get("id") != project_id]
    if existed or len(entries) != len(index):
        _write_atomic(_index_path(), _dump({"schema": SCHEMA, "projects": entries}))
    return existed
