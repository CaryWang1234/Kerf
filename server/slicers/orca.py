from __future__ import annotations

import os
import shlex
import shutil
import subprocess
import time
from pathlib import Path

from config import SERVER_ROOT
from kernels.scad import KernelError, format_stderr
from plate import PlateItem, build_3mf, gcode_filename, nest

GCODE_DIR = Path(os.environ.get("KERF_GCODE_DIR", SERVER_ROOT / "data" / "gcode"))
SLICE_TIMEOUT_SECONDS = 600


def gcode_output_dir() -> Path:
    return Path(os.environ.get("KERF_GCODE_DIR", str(GCODE_DIR)))

_ORCA_CANDIDATES = (
    Path(r"C:\Program Files\OrcaSlicer\orca-slicer.exe"),
    Path(r"C:\Program Files\OrcaSlicer\orca-slicer-console.exe"),
    Path(r"C:\Users\caryw\AppData\Local\Programs\OrcaSlicer\orca-slicer.exe"),
)


def find_orca() -> list[str] | None:
    override = os.environ.get("KERF_ORCA", "").strip()
    if override:
        parts = [part.strip('"') for part in shlex.split(override, posix=False)]
        if parts and (Path(parts[0]).is_file() or shutil.which(parts[0])):
            return parts
        return None

    for candidate in _ORCA_CANDIDATES:
        if candidate.is_file():
            return [str(candidate)]

    for name in ("orca-slicer", "OrcaSlicer", "orca-slicer-console"):
        found = shutil.which(name)
        if found:
            return [found]
    return None


def slice_plate(items: list[PlateItem], assembly_id: str, part_name: str = "plate") -> dict:
    executable = find_orca()
    if executable is None:
        return {
            "ok": False,
            "stage": "slice",
            "error": "OrcaSlicer 未安装",
            "hint": "安装 OrcaSlicer，或设置 KERF_ORCA 指向 orca-slicer.exe",
            "stderrTail": "",
        }

    settings = os.environ.get("KERF_ORCA_SETTINGS", "").strip()
    filaments = os.environ.get("KERF_ORCA_FILAMENTS", "").strip()
    if not settings or not filaments:
        return {
            "ok": False,
            "stage": "slice",
            "error": "OrcaSlicer 配置未提供",
            "hint": "设置 KERF_ORCA_SETTINGS（machine;process）与 KERF_ORCA_FILAMENTS，路径来自 OrcaSlicer 导出",
            "stderrTail": "",
        }

    try:
        placements = nest(items)
    except KernelError as error:
        return {
            "ok": False,
            "stage": error.stage,
            "error": error.message,
            "hint": error.hint,
            "stderrTail": "",
        }

    started = time.perf_counter()
    output_dir = gcode_output_dir()
    output_dir.mkdir(parents=True, exist_ok=True)
    plate_bytes = build_3mf(items, placements)

    with __import__("tempfile").TemporaryDirectory(prefix="kerf-orca-") as tmp:
        work_dir = Path(tmp)
        model_path = work_dir / "plate.3mf"
        model_path.write_bytes(plate_bytes)
        command = [
            *executable,
            "--export-gcode",
            "--outputdir",
            str(output_dir),
            "--load-settings",
            settings,
            "--load-filaments",
            filaments,
            str(model_path),
        ]
        try:
            completed = subprocess.run(
                command,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=SLICE_TIMEOUT_SECONDS,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired as error:
            return {
                "ok": False,
                "stage": "slice",
                "error": f"OrcaSlicer 切片超过 {SLICE_TIMEOUT_SECONDS} 秒",
                "hint": "降低模型复杂度",
                "stderrTail": format_stderr(str(error.stderr or "")),
            }

        stderr_tail = format_stderr(completed.stderr or "")
        if completed.returncode != 0:
            return {
                "ok": False,
                "stage": "slice",
                "error": "OrcaSlicer 切片失败",
                "hint": "检查配置路径与模型是否在热床内",
                "stderrTail": stderr_tail,
            }

        candidates = sorted(output_dir.glob("*.gcode"), key=lambda path: path.stat().st_mtime, reverse=True)
        if not candidates:
            return {
                "ok": False,
                "stage": "slice",
                "error": "OrcaSlicer 没有输出 G-code",
                "hint": "确认 --export-gcode 与 ORCA 配置",
                "stderrTail": stderr_tail,
            }

        newest = candidates[0]
        data = newest.read_bytes()
        filename = gcode_filename(assembly_id, part_name, data)
        final_path = output_dir / filename
        if newest != final_path:
            newest.replace(final_path)

    return {
        "ok": True,
        "placements": placements,
        "filename": filename,
        "gcodePath": str(final_path),
        "gcodeBytes": len(data),
        "durationMs": int((time.perf_counter() - started) * 1000),
        "stderrTail": stderr_tail,
    }
