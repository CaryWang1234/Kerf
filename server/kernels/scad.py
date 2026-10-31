from __future__ import annotations

import base64
import re
import subprocess
import tempfile
import time
from pathlib import Path

import numpy as np
import trimesh

from bom import merge_bom_items, parse_bom_lines
from config import find_openscad

PARAM_NAME_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
RENDER_TIMEOUT_SECONDS = 120
IMAGE_SIZE = "720,540"
BOM_MODULE = 'module bom(name, qty=1) { echo(str("BOM_ITEM|", name, "|", qty)); }\n'


class KernelError(Exception):
    def __init__(self, stage: str, message: str, stderr_tail: str = "", hint: str = "") -> None:
        super().__init__(message)
        self.stage = stage
        self.message = message
        self.stderr_tail = stderr_tail
        self.hint = hint


def format_stderr(stderr: str) -> str:
    """stderr 只保留最后 2000 字符 + 首个 ERROR 行（CLAUDE.md §6）。"""
    text = (stderr or "").strip()
    if not text:
        return ""
    first_error = ""
    for line in text.splitlines():
        if "ERROR" in line.upper():
            first_error = line.strip()
            break
    tail = text[-2000:]
    if first_error and first_error not in tail:
        return f"{first_error}\n{tail}"
    return tail


def _subprocess_flags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _format_param(name: str, value: float) -> str:
    if not PARAM_NAME_PATTERN.fullmatch(name):
        raise KernelError("precheck", f"非法参数名：{name}", hint="参数名必须匹配 [A-Za-z_][A-Za-z0-9_]*")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise KernelError("precheck", f"参数 {name} 必须是数字", hint="P1 只支持数值参数")
    number = float(value)
    if not np.isfinite(number):
        raise KernelError("precheck", f"参数 {name} 不是有限数字")
    return f"{name}={number:g}"


def _inject_bom_module(source: str) -> str:
    """补上 bom() 宏定义；用户已自定义时保留用户版本。"""
    if re.search(r"\bmodule\s+bom\s*\(", source):
        return source
    return BOM_MODULE + "\n" + source


def render(
    source: str,
    params: dict[str, float] | None = None,
    with_images: bool = True,
) -> dict:
    executable = find_openscad()
    if not executable:
        raise KernelError(
            "precheck",
            "OpenSCAD 未安装",
            hint="安装 OpenSCAD nightly 后重试；或设置 KERF_OPENSCAD 指向 openscad.exe",
        )

    started = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="kerf-scad-") as tmp:
        work_dir = Path(tmp)
        scad_path = work_dir / "model.scad"
        scad_path.write_text(_inject_bom_module(source), encoding="utf-8")
        stl_path = work_dir / "model.stl"

        command = [
            executable,
            "-o",
            str(stl_path),
            "--export-format",
            "binstl",
            "--backend",
            "Manifold",
        ]
        for name, value in (params or {}).items():
            command.extend(["-D", _format_param(name, value)])
        command.append(str(scad_path))

        try:
            completed = subprocess.run(
                command,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=RENDER_TIMEOUT_SECONDS,
                creationflags=_subprocess_flags(),
            )
        except subprocess.TimeoutExpired as error:
            raise KernelError(
                "render",
                f"OpenSCAD 渲染超过 {RENDER_TIMEOUT_SECONDS} 秒",
                format_stderr((error.stderr or b"").decode("utf-8", "replace") if isinstance(error.stderr, bytes) else (error.stderr or "")),
                "降低模型复杂度或减少 $fn",
            ) from error
        except OSError as error:
            raise KernelError("render", f"无法启动 OpenSCAD：{error}") from error

        stderr_tail = format_stderr(completed.stderr or "")
        bom_items = merge_bom_items(
            parse_bom_lines(f"{completed.stdout or ''}\n{completed.stderr or ''}")
        )
        if completed.returncode != 0 or not stl_path.is_file():
            raise KernelError(
                "render",
                "OpenSCAD 渲染失败",
                stderr_tail,
                "检查源码语法、参数范围，以及模型是否为空",
            )

        mesh = trimesh.load(stl_path, force="mesh")
        if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) == 0:
            raise KernelError("render", "OpenSCAD 没有输出任何三角形", stderr_tail, "确认顶层对象是 3D 实体")

        positions = np.asarray(mesh.vertices, dtype=np.float32).reshape(-1)
        indices = np.asarray(mesh.faces, dtype=np.uint32).reshape(-1)

        images: list[str] = []
        image_warning = ""
        if with_images:
            try:
                images = _render_views(executable, work_dir, scad_path, mesh)
            except Exception as error:  # 图片失败不阻断几何交付
                image_warning = f"三视图渲染失败：{error}"

        return {
            "mesh": {
                "positions": positions.tolist(),
                "indices": indices.tolist(),
            },
            "images": images,
            "bomItems": bom_items,
            "stderrTail": stderr_tail,
            "imageWarning": image_warning,
            "durationMs": int((time.perf_counter() - started) * 1000),
            "boundsMm": {
                "min": [float(value) for value in mesh.bounds[0]],
                "max": [float(value) for value in mesh.bounds[1]],
            },
        }


def _render_views(executable: str, work_dir: Path, scad_path: Path, mesh: trimesh.Trimesh) -> list[str]:
    bounds = np.asarray(mesh.bounds, dtype=np.float64)
    center = bounds.mean(axis=0)
    diagonal = float(np.linalg.norm(bounds[1] - bounds[0]))
    distance = max(diagonal * 2.2, 40.0)

    views = {
        "iso": center + np.array([distance, -distance, distance * 0.75]),
        "front": center + np.array([0.0, -distance, 0.0]),
        "top": center + np.array([0.0, -0.001, distance]),
    }

    images: list[str] = []
    for name, eye in views.items():
        png_path = work_dir / f"view-{name}.png"
        camera = ",".join(f"{value:.4f}" for value in [*eye, *center])
        completed = subprocess.run(
            [
                executable,
                "-o",
                str(png_path),
                f"--imgsize={IMAGE_SIZE}",
                f"--camera={camera}",
                "--projection=p",
                "--render=true",
                "--colorscheme=Starnight",
                str(scad_path),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=RENDER_TIMEOUT_SECONDS,
            creationflags=_subprocess_flags(),
        )
        if completed.returncode != 0 or not png_path.is_file():
            raise RuntimeError(format_stderr(completed.stderr or "") or f"{name} 视图导出失败")
        images.append("data:image/png;base64," + base64.b64encode(png_path.read_bytes()).decode("ascii"))
    return images
