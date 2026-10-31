from __future__ import annotations

import os
import shutil
from pathlib import Path

SERVER_ROOT = Path(__file__).resolve().parent
DATA_DIR = SERVER_ROOT / "data"
EXAMPLES_DIR = SERVER_ROOT / "examples"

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
