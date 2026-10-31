from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

SERVER_ROOT = Path(__file__).resolve().parent

# PyInstaller onefile 会把资源解压到 sys._MEIPASS；运行时数据必须写到 exe 旁，
# 否则重启后 SQLite/网格缓存会随临时目录一起消失。
IS_FROZEN = bool(getattr(sys, "frozen", False))
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", SERVER_ROOT)) if IS_FROZEN else SERVER_ROOT

# 只读资源（示例模型、标准件库）随 exe 打包
ASSETS_DIR = BUNDLE_ROOT / "data"
EXAMPLES_DIR = BUNDLE_ROOT / "examples"

# 前端静态产物：冻结后在 _internal/web；源码态读取 next export 的 out/
_default_web_dir = BUNDLE_ROOT / "web" if IS_FROZEN else SERVER_ROOT.parent / "out"
WEB_DIR = Path(os.environ.get("KERF_WEB_DIR", _default_web_dir))

# 可写运行时数据（SQLite、网格缓存、G-code）
_default_data_dir = Path(sys.executable).resolve().parent / "data" if IS_FROZEN else SERVER_ROOT / "data"
DATA_DIR = Path(os.environ.get("KERF_DATA_DIR", _default_data_dir))

_OPENSCAD_CANDIDATES = (
    Path(r"C:\Program Files\OpenSCAD (Nightly)\openscad.exe"),
    Path(r"C:\Program Files\OpenSCAD\openscad.exe"),
    Path(r"C:\Program Files (x86)\OpenSCAD\openscad.exe"),
)


def find_openscad() -> str | None:
    override = os.environ.get("KERF_OPENSCAD")
    if override and Path(override).is_file():
        return override

    found = shutil.which("openscad")
    if found:
        return found

    for candidate in _OPENSCAD_CANDIDATES:
        if candidate.is_file():
            return str(candidate)
    return None


def openscad_version(executable: str | None = None) -> str | None:
    import subprocess

    exe = executable or find_openscad()
    if not exe:
        return None
    try:
        completed = subprocess.run(
            [exe, "--version"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None
    output = (completed.stdout or completed.stderr or "").strip().splitlines()
    return output[0] if output else None


SIDECAR_HOST = os.environ.get("KERF_SIDECAR_HOST", "127.0.0.1")
SIDECAR_PORT = int(os.environ.get("KERF_SIDECAR_PORT", "8765"))
