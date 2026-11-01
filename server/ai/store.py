from __future__ import annotations

import json
import sqlite3
import time
import uuid
from pathlib import Path

from config import EXAMPLES_DIR
from tools import extract_params as params_tool

from ai.config import AI_DIR, MESH_DIR, ensure_dirs

DB_PATH = AI_DIR / "kerf_ai.db"
MESH_JSON_LIMIT = 120_000


def _connect() -> sqlite3.Connection:
    ensure_dirs()
    connection = sqlite3.connect(str(DB_PATH), timeout=20)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA busy_timeout=20000")
    return connection


def init_db() -> None:
    ensure_dirs()
    MESH_DIR.mkdir(parents=True, exist_ok=True)
    with _connect() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL,
                approval_mode TEXT NOT NULL DEFAULT 'auto',
                model TEXT NOT NULL DEFAULT '',
                workspace_json TEXT NOT NULL,
                context_json TEXT NOT NULL DEFAULT '{}'
            );
            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL DEFAULT '',
                reasoning TEXT NOT NULL DEFAULT '',
                tool_calls_json TEXT NOT NULL DEFAULT '[]',
                created_at REAL NOT NULL,
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_messages_session
                ON messages(session_id, created_at);
            CREATE TABLE IF NOT EXISTS todos (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                content TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                position INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL,
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_todos_session
                ON todos(session_id, position, created_at);
            """
        )
        columns = {row["name"] for row in connection.execute("PRAGMA table_info(sessions)")}
        if "context_json" not in columns:
            # 老库补列：工作台快照字段是后加的
            connection.execute(
                "ALTER TABLE sessions ADD COLUMN context_json TEXT NOT NULL DEFAULT '{}'"
            )


def default_workspace() -> dict:
    path = EXAMPLES_DIR / "phone-holder.scad"
    source = path.read_text(encoding="utf-8") if path.is_file() else "cube([20, 20, 20]);\n"
    definitions = params_tool.extract_params(source)
    return {
        "modelName": path.name if path.is_file() else "untitled.scad",
        "source": source,
        "params": definitions,
        "values": {item["name"]: item["value"] for item in definitions},
        "render": None,
        "meshVersion": 0,
        "plate": None,
    }


def create_session(title: str = "新对话", workspace: dict | None = None) -> dict:
    session_id = uuid.uuid4().hex[:12]
    now = time.time()
    workspace = workspace or default_workspace()
    with _connect() as connection:
        connection.execute(
            "INSERT INTO sessions (id, title, created_at, updated_at, approval_mode, model, workspace_json)"
            " VALUES (?, ?, ?, ?, 'auto', '', ?)",
            (session_id, title, now, now, json.dumps(workspace, ensure_ascii=False)),
        )
    return get_session(session_id) or {}


def _session_row(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "title": row["title"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "approvalMode": row["approval_mode"],
        "model": row["model"],
        "workspace": json.loads(row["workspace_json"]),
        "context": _context_of(row),
    }


def _context_of(row: sqlite3.Row) -> dict:
    try:
        keys = row.keys()
    except AttributeError:
        return {}
    if "context_json" not in keys:
        return {}
    try:
        value = json.loads(row["context_json"] or "{}")
    except (json.JSONDecodeError, TypeError):
        return {}
    return value if isinstance(value, dict) else {}


def get_session(session_id: str) -> dict | None:
    with _connect() as connection:
        row = connection.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
    return _session_row(row) if row else None


def list_sessions() -> list[dict]:
    with _connect() as connection:
        rows = connection.execute(
            "SELECT * FROM sessions ORDER BY updated_at DESC"
        ).fetchall()
        sessions = []
        for row in rows:
            last = connection.execute(
                "SELECT content, role FROM messages WHERE session_id = ?"
                " ORDER BY created_at DESC LIMIT 1",
                (row["id"],),
            ).fetchone()
            count = connection.execute(
                "SELECT COUNT(*) FROM messages WHERE session_id = ?", (row["id"],)
            ).fetchone()[0]
            session = _session_row(row)
            session.pop("workspace", None)
            session.pop("context", None)
            session["preview"] = (last["content"][:80] if last else "")
            session["messageCount"] = int(count)
            sessions.append(session)
    return sessions


def update_session(
    session_id: str,
    *,
    title: str | None = None,
    approval_mode: str | None = None,
    model: str | None = None,
) -> dict | None:
    fields: list[str] = []
    values: list[object] = []
    if title is not None:
        fields.append("title = ?")
        values.append(title.strip()[:120] or "新对话")
    if approval_mode is not None:
        if approval_mode not in {"auto", "manual"}:
            raise ValueError("approval_mode 只能是 auto 或 manual")
        fields.append("approval_mode = ?")
        values.append(approval_mode)
    if model is not None:
        fields.append("model = ?")
        values.append(model)
    if not fields:
        return get_session(session_id)
    fields.append("updated_at = ?")
    values.append(time.time())
    values.append(session_id)
    with _connect() as connection:
        connection.execute(f"UPDATE sessions SET {', '.join(fields)} WHERE id = ?", values)
    return get_session(session_id)


def delete_session(session_id: str) -> None:
    with _connect() as connection:
        connection.execute("DELETE FROM messages WHERE session_id = ?", (session_id,))
        connection.execute("DELETE FROM todos WHERE session_id = ?", (session_id,))
        connection.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
    path = mesh_path(session_id)
    if path.is_file():
        path.unlink(missing_ok=True)


def touch_title(session_id: str, text: str) -> None:
    session = get_session(session_id)
    if not session or session["title"] != "新对话":
        return
    cleaned = " ".join(text.strip().split())
    if not cleaned:
        return
    update_session(session_id, title=cleaned[:28])


def append_message(
    session_id: str,
    role: str,
    content: str,
    reasoning: str = "",
    tool_calls: list[dict] | None = None,
) -> dict:
    message_id = uuid.uuid4().hex[:12]
    now = time.time()
    calls = tool_calls or []
    with _connect() as connection:
        connection.execute(
            "INSERT INTO messages (id, session_id, role, content, reasoning, tool_calls_json, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (message_id, session_id, role, content, reasoning, json.dumps(calls, ensure_ascii=False), now),
        )
        connection.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (now, session_id))
    return {
        "id": message_id,
        "sessionId": session_id,
        "role": role,
        "content": content,
        "reasoning": reasoning,
        "toolCalls": calls,
        "createdAt": now,
    }


def list_messages(session_id: str) -> list[dict]:
    with _connect() as connection:
        rows = connection.execute(
            "SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC",
            (session_id,),
        ).fetchall()
    return [
        {
            "id": row["id"],
            "sessionId": row["session_id"],
            "role": row["role"],
            "content": row["content"],
            "reasoning": row["reasoning"],
            "toolCalls": json.loads(row["tool_calls_json"] or "[]"),
            "createdAt": row["created_at"],
        }
        for row in rows
    ]


def load_workspace(session_id: str) -> dict | None:
    session = get_session(session_id)
    return session["workspace"] if session else None


def save_workspace(session_id: str, workspace: dict) -> None:
    with _connect() as connection:
        connection.execute(
            "UPDATE sessions SET workspace_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(workspace, ensure_ascii=False), time.time(), session_id),
        )


def save_context(session_id: str, context: dict) -> None:
    """前端工作台快照：页面状态、切片结果、BOM 缺口等，供 system prompt 渲染。"""
    with _connect() as connection:
        connection.execute(
            "UPDATE sessions SET context_json = ?, updated_at = ? WHERE id = ?",
            (json.dumps(context, ensure_ascii=False), time.time(), session_id),
        )


def load_context(session_id: str) -> dict:
    session = get_session(session_id)
    return (session or {}).get("context") or {}


def mesh_path(session_id: str) -> Path:
    return MESH_DIR / f"{session_id}.json"


def save_mesh(session_id: str, positions: list[float], indices: list[int]) -> None:
    ensure_dirs()
    payload = {
        "positions": [round(float(value), 6) for value in positions],
        "indices": [int(value) for value in indices],
    }
    mesh_path(session_id).write_text(
        json.dumps(payload, separators=(",", ":")),
        encoding="utf-8",
    )


def load_mesh(session_id: str) -> dict | None:
    path = mesh_path(session_id)
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def workspace_payload(session_id: str, include_mesh: bool = True) -> dict | None:
    workspace = load_workspace(session_id)
    if workspace is None:
        return None
    payload = dict(workspace)
    mesh = load_mesh(session_id) if include_mesh else None
    if mesh is not None:
        triangles = len(mesh.get("indices", [])) // 3
        if triangles <= MESH_JSON_LIMIT:
            payload["mesh"] = mesh
        else:
            payload["meshOmitted"] = True
    return payload


def session_payload(session_id: str) -> dict | None:
    session = get_session(session_id)
    if session is None:
        return None
    workspace = workspace_payload(session_id, include_mesh=True)
    return {
        "session": {key: value for key, value in session.items() if key != "workspace"},
        "workspace": workspace,
        "context": session.get("context") or {},
        "messages": list_messages(session_id),
        "todos": list_todos(session_id),
    }


def _todo_row(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "content": row["content"],
        "status": row["status"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def list_todos(session_id: str) -> list[dict]:
    with _connect() as connection:
        rows = connection.execute(
            "SELECT * FROM todos WHERE session_id = ? ORDER BY position ASC, created_at ASC",
            (session_id,),
        ).fetchall()
    return [_todo_row(row) for row in rows]


def _insert_todo(connection: sqlite3.Connection, session_id: str, content: str, position: int) -> dict:
    todo_id = "t" + uuid.uuid4().hex[:8]
    now = time.time()
    connection.execute(
        "INSERT INTO todos (id, session_id, content, status, position, created_at, updated_at)"
        " VALUES (?, ?, ?, 'pending', ?, ?, ?)",
        (todo_id, session_id, content.strip()[:300], position, now, now),
    )
    return {
        "id": todo_id,
        "content": content.strip()[:300],
        "status": "pending",
        "createdAt": now,
        "updatedAt": now,
    }


def set_todos(session_id: str, contents: list[str]) -> list[dict]:
    with _connect() as connection:
        connection.execute("DELETE FROM todos WHERE session_id = ?", (session_id,))
        for position, content in enumerate(contents):
            if str(content).strip():
                _insert_todo(connection, session_id, str(content), position)
    _touch(session_id)
    return list_todos(session_id)


def add_todos(session_id: str, contents: list[str]) -> list[dict]:
    existing = list_todos(session_id)
    position = len(existing)
    with _connect() as connection:
        for content in contents:
            if str(content).strip():
                _insert_todo(connection, session_id, str(content), position)
                position += 1
    _touch(session_id)
    return list_todos(session_id)


def update_todos(session_id: str, updates: list[dict]) -> list[dict]:
    with _connect() as connection:
        for update in updates:
            todo_id = str(update.get("id", "")).strip()
            status = str(update.get("status", "")).strip()
            if not todo_id or status not in {"pending", "in_progress", "done", "blocked"}:
                continue
            connection.execute(
                "UPDATE todos SET status = ?, updated_at = ? WHERE session_id = ? AND id = ?",
                (status, time.time(), session_id, todo_id),
            )
    _touch(session_id)
    return list_todos(session_id)


def remove_todos(session_id: str, ids: list[str]) -> list[dict]:
    with _connect() as connection:
        for todo_id in ids:
            connection.execute(
                "DELETE FROM todos WHERE session_id = ? AND id = ?",
                (session_id, str(todo_id)),
            )
    _touch(session_id)
    return list_todos(session_id)


def clear_todos(session_id: str) -> list[dict]:
    with _connect() as connection:
        connection.execute("DELETE FROM todos WHERE session_id = ?", (session_id,))
    _touch(session_id)
    return []


def _touch(session_id: str) -> None:
    with _connect() as connection:
        connection.execute("UPDATE sessions SET updated_at = ? WHERE id = ?", (time.time(), session_id))
