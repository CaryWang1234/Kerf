from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import time
import zipfile
from pathlib import Path

from config import DATA_DIR
from kernels.scad import KernelError, format_stderr
from plate import PlateItem, build_3mf, gcode_filename, nest
from slicers import params as slice_params
from slicers import registry

SLICE_TIMEOUT_SECONDS = 600


def gcode_output_dir() -> Path:
    return Path(os.environ.get("KERF_GCODE_DIR", str(DATA_DIR / "gcode")))


def _legacy_orca_profiles() -> tuple[str, str]:
    settings = os.environ.get("KERF_ORCA_SETTINGS", "").strip()
    filaments = os.environ.get("KERF_ORCA_FILAMENTS", "").strip()
    return settings, filaments


def _failure(
    error: str,
    hint: str,
    *,
    engine: str = "",
    engine_label: str = "",
    stderr_tail: str = "",
) -> dict:
    return {
        "ok": False,
        "stage": "slice",
        "engine": engine,
        "engineLabel": engine_label,
        "error": error,
        "hint": hint,
        "stderrTail": stderr_tail,
    }


def _process_with_overrides(
    process_path: Path,
    overrides: dict,
    work_dir: Path,
    engine_id: str,
) -> tuple[Path, list[str], list[str]]:
    """把逻辑参数写进工艺预设的副本；未在本机核实过的引擎键名一律丢弃并回显。"""
    ini, applied, dropped = slice_params.apply(overrides, engine_id)
    if not ini:
        return process_path, applied, dropped
    try:
        data = json.loads(process_path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return process_path, [], sorted(overrides)
    if not isinstance(data, dict):
        return process_path, [], sorted(overrides)
    for key, value in ini.items():
        data[key] = value
    data.setdefault("type", "process")
    target = work_dir / "process.overrides.json"
    target.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return target, applied, dropped


def _run(command: list[str], work_dir: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        command,
        cwd=work_dir,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=SLICE_TIMEOUT_SECONDS,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def _output_tail(completed: subprocess.CompletedProcess) -> str:
    text = completed.stderr or completed.stdout or ""
    return format_stderr(text)


def _read_result(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _print_time(gcode: bytes) -> str:
    match = re.search(rb";\s*model printing time:\s*([^;\r\n]+)", gcode[:40000])
    if not match:
        return ""
    return match.group(1).decode("utf-8", "replace").strip()


def _finish(
    data: bytes,
    assembly_id: str,
    part_name: str,
    *,
    engine: str,
    engine_label: str,
    profile: dict,
    placements: list[dict],
    bed_mm: float,
    duration_ms: int,
    stderr_tail: str,
) -> dict:
    filename = gcode_filename(assembly_id, part_name, data)
    output_dir = gcode_output_dir()
    output_dir.mkdir(parents=True, exist_ok=True)
    final_path = output_dir / filename
    final_path.write_bytes(data)
    return {
        "ok": True,
        "engine": engine,
        "engineLabel": engine_label,
        "profile": profile,
        "placements": placements,
        "filename": filename,
        "gcodePath": str(final_path),
        "gcodeBytes": len(data),
        "durationMs": duration_ms,
        "stderrTail": stderr_tail,
        "bedMm": bed_mm,
        "printTime": _print_time(data),
    }


def _slice_bambu(
    command: tuple[str, ...],
    items: list[PlateItem],
    placements: list[dict],
    plate_bytes: bytes,
    *,
    machine: Path,
    process: Path,
    filament: Path,
    profile: dict,
    assembly_id: str,
    part_name: str,
    bed_mm: float,
    started: float,
    work_dir: Path,
) -> dict:
    model_path = work_dir / "plate.3mf"
    model_path.write_bytes(plate_bytes)
    archive_path = work_dir / "output.gcode.3mf"
    cli = [
        *command,
        "--allow-newer-file",
        "--load-settings",
        f"{machine};{process}",
        "--load-filaments",
        str(filament),
        "--slice",
        "0",
        "--export-3mf",
        str(archive_path),
        str(model_path),
    ]
    try:
        completed = _run(cli, work_dir)
    except subprocess.TimeoutExpired as error:
        return _failure(
            f"Bambu Studio 切片超过 {SLICE_TIMEOUT_SECONDS} 秒",
            "降低模型复杂度或减少排盘数量",
            engine="bambu",
            engine_label="Bambu Studio",
            stderr_tail=format_stderr(str(error.stderr or "")),
        )

    result = _read_result(work_dir / "result.json")
    stderr_tail = _output_tail(completed)
    return_code = result.get("return_code")
    if completed.returncode != 0 or return_code not in (None, 0) or not archive_path.is_file():
        message = str(result.get("error_string") or "").strip()
        if not message or message.lower() == "success.":
            message = "Bambu Studio 切片失败"
        return _failure(
            message,
            "检查机型/工艺/材料预设，确认模型在热床内",
            engine="bambu",
            engine_label="Bambu Studio",
            stderr_tail=stderr_tail,
        )

    try:
        with zipfile.ZipFile(archive_path) as archive:
            gcode_names = [
                name
                for name in archive.namelist()
                if name.startswith("Metadata/plate_") and name.endswith(".gcode")
            ]
            if not gcode_names:
                return _failure(
                    "Bambu Studio 输出中没有 G-code",
                    "确认预设包含可打印的盘",
                    engine="bambu",
                    engine_label="Bambu Studio",
                    stderr_tail=stderr_tail,
                )
            data = archive.read(sorted(gcode_names)[0])
    except (OSError, zipfile.BadZipFile):
        return _failure(
            "无法读取 Bambu Studio 输出的 3MF",
            "重新切片；若持续失败，检查磁盘空间",
            engine="bambu",
            engine_label="Bambu Studio",
            stderr_tail=stderr_tail,
        )

    return _finish(
        data,
        assembly_id,
        part_name,
        engine="bambu",
        engine_label="Bambu Studio",
        profile=profile,
        placements=placements,
        bed_mm=bed_mm,
        duration_ms=int((time.perf_counter() - started) * 1000),
        stderr_tail=stderr_tail,
    )


def _orca_command(
    command: tuple[str, ...],
    settings_files: list[Path],
    filaments: list[Path],
    model_path: Path,
    output_dir: Path,
    repeated: bool,
) -> list[str]:
    cli = [*command, "--export-gcode", "--outputdir", str(output_dir)]
    if repeated:
        for settings_file in settings_files:
            cli.extend(["--load-settings", str(settings_file)])
        for filament in filaments:
            cli.extend(["--load-filaments", str(filament)])
    else:
        cli.extend(["--load-settings", ";".join(str(path) for path in settings_files)])
        cli.extend(["--load-filaments", ";".join(str(path) for path in filaments)])
    cli.append(str(model_path))
    return cli


def _slice_orca(
    command: tuple[str, ...],
    items: list[PlateItem],
    placements: list[dict],
    plate_bytes: bytes,
    *,
    settings_files: list[Path],
    filaments: list[Path],
    profile: dict,
    assembly_id: str,
    part_name: str,
    bed_mm: float,
    started: float,
    work_dir: Path,
) -> dict:
    model_path = work_dir / "plate.3mf"
    model_path.write_bytes(plate_bytes)
    output_dir = work_dir / "output"
    output_dir.mkdir(parents=True, exist_ok=True)
    cli = _orca_command(command, settings_files, filaments, model_path, output_dir, repeated=False)
    try:
        completed = _run(cli, work_dir)
    except subprocess.TimeoutExpired as error:
        return _failure(
            f"OrcaSlicer 切片超过 {SLICE_TIMEOUT_SECONDS} 秒",
            "降低模型复杂度或减少排盘数量",
            engine="orca",
            engine_label="OrcaSlicer",
            stderr_tail=format_stderr(str(error.stderr or "")),
        )
    stderr_tail = _output_tail(completed)
    if completed.returncode != 0:
        combined = (completed.stderr or completed.stdout or "").lower()
        if "load-settings" in combined or "unknown config type" in combined:
            retry = _orca_command(
                command, settings_files, filaments, model_path, output_dir, repeated=True
            )
            try:
                completed = _run(retry, work_dir)
                stderr_tail = _output_tail(completed)
            except subprocess.TimeoutExpired:
                pass
    if completed.returncode != 0:
        return _failure(
            "OrcaSlicer 切片失败",
            "检查机型/工艺/材料预设与热床尺寸",
            engine="orca",
            engine_label="OrcaSlicer",
            stderr_tail=stderr_tail,
        )

    candidates = sorted(
        output_dir.glob("*.gcode"), key=lambda path: path.stat().st_mtime, reverse=True
    )
    if not candidates:
        return _failure(
            "OrcaSlicer 没有输出 G-code",
            "确认 --export-gcode 与预设路径有效",
            engine="orca",
            engine_label="OrcaSlicer",
            stderr_tail=stderr_tail,
        )
    data = candidates[0].read_bytes()
    return _finish(
        data,
        assembly_id,
        part_name,
        engine="orca",
        engine_label="OrcaSlicer",
        profile=profile,
        placements=placements,
        bed_mm=bed_mm,
        duration_ms=int((time.perf_counter() - started) * 1000),
        stderr_tail=stderr_tail,
    )


def slice_plate(
    items: list[PlateItem],
    assembly_id: str,
    part_name: str = "plate",
    *,
    bed_mm: float | None = None,
) -> dict:
    engines = registry.discover_engines()
    snapshot = registry.resolve_selection(engines)
    if not engines:
        return _failure(
            "未检测到切片器",
            "安装 Bambu Studio 或 OrcaSlicer 后重试；也可设置 KERF_BAMBU / KERF_ORCA",
        )

    engine = next((item for item in engines if item.id == snapshot.get("engine")), None)
    if engine is None:
        engine = engines[0]

    legacy_settings, legacy_filaments = _legacy_orca_profiles()
    legacy = (
        engine.id == "orca"
        and not snapshot.get("ready")
        and bool(legacy_settings)
        and bool(legacy_filaments)
    )

    if not snapshot.get("ready") and not legacy:
        return _failure(
            snapshot.get("hint") or "切片设置不完整",
            "在打印页选择机型、工艺与材料，或检查预设目录",
            engine=engine.id,
            engine_label=engine.label,
        )

    settings_files: list[Path] = []
    filaments: list[Path] = []
    profile: dict = {}
    if legacy:
        settings_files = [Path(part.strip()) for part in legacy_settings.split(";") if part.strip()]
        filaments = [Path(part.strip()) for part in legacy_filaments.split(";") if part.strip()]
        profile = {
            "machine": "环境变量配置",
            "process": "KERF_ORCA_SETTINGS",
            "filament": "KERF_ORCA_FILAMENTS",
        }
        missing = [path for path in settings_files + filaments if not path.is_file()]
        if missing:
            return _failure(
                "OrcaSlicer 环境变量配置不存在",
                f"检查路径：{missing[0]}",
                engine="orca",
                engine_label="OrcaSlicer",
            )
        effective_bed = bed_mm or 220.0
        overrides: dict = {}
    else:
        machine = snapshot.get("machine") or {}
        process = snapshot.get("process") or {}
        filament = snapshot.get("filament") or {}
        if not machine.get("path") or not process.get("path") or not filament.get("path"):
            return _failure(
                "切片预设不完整",
                "在打印页重新选择机型、工艺与材料",
                engine=engine.id,
                engine_label=engine.label,
            )
        profile = {
            "machine": machine.get("name", ""),
            "process": process.get("name", ""),
            "filament": filament.get("name", ""),
        }
        effective_bed = bed_mm or snapshot.get("bedMmMin") or 220.0
        overrides = snapshot.get("overrides") or {}

    try:
        placements = nest(items, effective_bed)
    except KernelError as error:
        return _failure(
            error.message,
            error.hint,
            engine=engine.id,
            engine_label=engine.label,
        )
    except Exception as error:
        return _failure(
            f"{type(error).__name__}: {error}",
            "检查排盘参数",
            engine=engine.id,
            engine_label=engine.label,
        )

    started = time.perf_counter()
    plate_bytes = build_3mf(items, placements)

    with tempfile.TemporaryDirectory(prefix="kerf-slice-") as tmp:
        work_dir = Path(tmp)
        if legacy:
            return _reported(
                _slice_orca(
                    engine.command,
                    items,
                    placements,
                    plate_bytes,
                    settings_files=settings_files,
                    filaments=filaments,
                    profile=profile,
                    assembly_id=assembly_id,
                    part_name=part_name,
                    bed_mm=effective_bed,
                    started=started,
                    work_dir=work_dir,
                ),
                [],
                [],
            )
        if engine.id == "bambu":
            machine_path = Path(str(snapshot["machine"]["path"]))
            process_path, applied, dropped = _process_with_overrides(
                Path(str(snapshot["process"]["path"])), overrides, work_dir, engine.id
            )
            filament_path = Path(str(snapshot["filament"]["path"]))
            return _reported(
                _slice_bambu(
                    engine.command,
                    items,
                    placements,
                    plate_bytes,
                    machine=machine_path,
                    process=process_path,
                    filament=filament_path,
                    profile=profile,
                    assembly_id=assembly_id,
                    part_name=part_name,
                    bed_mm=effective_bed,
                    started=started,
                    work_dir=work_dir,
                ),
                applied,
                dropped,
            )

        machine_path = Path(str(snapshot["machine"]["path"]))
        process_path, applied, dropped = _process_with_overrides(
            Path(str(snapshot["process"]["path"])), overrides, work_dir, engine.id
        )
        filament_path = Path(str(snapshot["filament"]["path"]))
        return _reported(
            _slice_orca(
                engine.command,
                items,
                placements,
                plate_bytes,
                settings_files=[machine_path, process_path],
                filaments=[filament_path],
                profile=profile,
                assembly_id=assembly_id,
                part_name=part_name,
                bed_mm=effective_bed,
                started=started,
                work_dir=work_dir,
            ),
            applied,
            dropped,
        )


def _reported(result: dict, applied: list[str], dropped: list[str]) -> dict:
    """切片结果必须说清哪些覆盖真的生效了：写进 JSON 不等于引擎认这个键。"""
    result["appliedOverrides"] = applied
    result["droppedOverrides"] = dropped
    return result
