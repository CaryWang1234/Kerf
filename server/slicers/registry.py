from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import sys
import threading
from dataclasses import dataclass
from pathlib import Path

from config import DATA_DIR

SETTINGS_PATH = DATA_DIR / "slicer_settings.json"
CATEGORIES = ("machine", "process", "filament")
DEFAULT_OVERRIDES = {"layerHeightMm": None, "infillPct": None, "support": None}
DEFAULT_SETTINGS = {"engine": "", "selections": {}, "overrides": dict(DEFAULT_OVERRIDES)}
SOURCE_ORDER = {"user": 0, "downloaded": 1, "system": 2, "install": 3}

_lock = threading.Lock()


@dataclass(frozen=True)
class Engine:
    id: str
    label: str
    command: tuple[str, ...]
    roots: tuple[Path, ...]


@dataclass(frozen=True)
class Preset:
    name: str
    path: Path
    category: str
    source: str
    data: dict
    base: bool


def _data_roots(name: str) -> list[Path]:
    roots: list[Path] = []
    if sys.platform == "win32":
        for key in ("APPDATA", "LOCALAPPDATA"):
            value = os.environ.get(key, "").strip()
            if value:
                roots.append(Path(value) / name)
    elif sys.platform == "darwin":
        roots.append(Path.home() / "Library" / "Application Support" / name)
    else:
        roots.append(Path.home() / ".config" / name)
        roots.append(Path.home() / ".local" / "share" / name)
    return roots


def _dedupe_dirs(paths: list[Path]) -> tuple[Path, ...]:
    seen: set[str] = set()
    result: list[Path] = []
    for path in paths:
        try:
            key = os.path.normcase(str(path.resolve()))
        except OSError:
            key = os.path.normcase(str(path))
        if key in seen or not path.is_dir():
            continue
        seen.add(key)
        result.append(path)
    return tuple(result)


def _override_command(name: str) -> tuple[str, ...]:
    value = os.environ.get(name, "").strip()
    if not value:
        return ()
    parts = tuple(part.strip('"') for part in shlex.split(value, posix=False))
    if not parts:
        return ()
    if Path(parts[0]).is_file() or shutil.which(parts[0]):
        return parts
    return ()


def _first_executable(
    override: tuple[str, ...],
    candidates: list[Path],
    which_names: tuple[str, ...],
) -> tuple[str, ...]:
    if override:
        return override
    for candidate in candidates:
        if candidate.is_file():
            return (str(candidate),)
    for name in which_names:
        found = shutil.which(name)
        if found:
            return (found,)
    return ()


def _bambu_engine() -> Engine | None:
    program_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
    local_app = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local")))
    if sys.platform == "win32":
        candidates = [
            program_files / "Bambu Studio" / "bambu-studio.exe",
            program_files / "BambuStudio" / "bambu-studio.exe",
            local_app / "Programs" / "Bambu Studio" / "bambu-studio.exe",
        ]
    elif sys.platform == "darwin":
        candidates = [
            Path("/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"),
            Path("/Applications/Bambu Studio.app/Contents/MacOS/BambuStudio"),
        ]
    else:
        candidates = [Path("/usr/bin/bambu-studio"), Path("/usr/local/bin/bambu-studio")]

    command = _first_executable(
        _override_command("KERF_BAMBU"), candidates, ("bambu-studio", "BambuStudio")
    )
    if not command:
        return None

    executable = Path(command[0])
    roots: list[Path] = []
    for base in _data_roots("BambuStudio"):
        user_dir = base / "user"
        if user_dir.is_dir():
            roots.extend(sorted(path for path in user_dir.iterdir() if path.is_dir()))
        roots.extend([base / "ota" / "presets", base / "system"])
    roots.extend(
        [
            executable.parent / "resources" / "profiles",
            executable.parent.parent / "resources" / "profiles",
        ]
    )
    return Engine("bambu", "Bambu Studio", command, _dedupe_dirs(roots))


def _orca_engine() -> Engine | None:
    program_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
    local_app = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local")))
    if sys.platform == "win32":
        candidates = [
            program_files / "OrcaSlicer" / "orca-slicer.exe",
            program_files / "OrcaSlicer" / "orca-slicer-console.exe",
            local_app / "Programs" / "OrcaSlicer" / "orca-slicer.exe",
            local_app / "Programs" / "OrcaSlicer" / "orca-slicer-console.exe",
        ]
    elif sys.platform == "darwin":
        candidates = [
            Path("/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer"),
            Path("/Applications/orca-slicer.app/Contents/MacOS/orca-slicer"),
        ]
    else:
        candidates = [
            Path("/usr/bin/orca-slicer"),
            Path("/usr/local/bin/orca-slicer"),
            Path("/opt/OrcaSlicer/orca-slicer"),
        ]

    command = _first_executable(
        _override_command("KERF_ORCA"),
        candidates,
        ("orca-slicer", "OrcaSlicer", "orca-slicer-console"),
    )
    if not command:
        return None

    executable = Path(command[0])
    roots: list[Path] = []
    for base in _data_roots("OrcaSlicer"):
        user_dir = base / "user"
        if user_dir.is_dir():
            roots.extend(sorted(path for path in user_dir.iterdir() if path.is_dir()))
        roots.append(base / "system")
    roots.extend(
        [
            executable.parent / "resources" / "profiles",
            executable.parent.parent / "resources" / "profiles",
        ]
    )
    return Engine("orca", "OrcaSlicer", command, _dedupe_dirs(roots))


def discover_engines() -> list[Engine]:
    engines = [_bambu_engine(), _orca_engine()]
    return [engine for engine in engines if engine is not None]


def _source_of(path: Path) -> str:
    parts = {part.lower() for part in path.parts}
    if "user" in parts:
        return "user"
    if "ota" in parts:
        return "downloaded"
    if "system" in parts:
        return "system"
    return "install"


def _category_dirs(root: Path):
    direct = [(category, root / category) for category in CATEGORIES if (root / category).is_dir()]
    if direct:
        yield from direct
        return
    try:
        vendors = sorted(path for path in root.iterdir() if path.is_dir())
    except OSError:
        return
    for vendor in vendors:
        for category in CATEGORIES:
            path = vendor / category
            if path.is_dir():
                yield category, path


def _category_files(engine: Engine, category: str):
    seen: set[str] = set()
    for root in engine.roots:
        for current, directory in _category_dirs(root):
            if current != category:
                continue
            source = _source_of(directory)
            try:
                files = sorted(directory.rglob("*.json"))
            except OSError:
                continue
            for path in files:
                key = path.name.casefold()
                if key in seen:
                    continue
                seen.add(key)
                yield path, source


def _is_base_file(path: Path) -> bool:
    stem = path.stem.casefold()
    return stem.startswith("fdm_") or "template" in stem


def _parse_preset(path: Path, category: str, source: str) -> Preset | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    if not any(key in data for key in ("name", "type", "inherits", "from", "instantiation")):
        return None
    if str(data.get("type") or category) != category:
        return None
    name = str(data.get("name") or path.stem).strip()
    if not name:
        return None
    base = _is_base_file(path) or data.get("instantiation") is False
    return Preset(name=name, path=path, category=category, source=source, data=data, base=base)


def _index_presets(presets: list[Preset]) -> dict[tuple[str, str], Preset]:
    index: dict[tuple[str, str], Preset] = {}
    for preset in presets:
        index.setdefault((preset.category, preset.name.casefold()), preset)
    return index


def resolve_preset(preset: Preset, index: dict[tuple[str, str], Preset]) -> dict:
    chain: list[Preset] = []
    current: Preset | None = preset
    visited: set[str] = set()
    while current is not None and len(chain) < 16:
        key = os.path.normcase(str(current.path))
        if key in visited:
            break
        visited.add(key)
        chain.append(current)
        parent = str(current.data.get("inherits") or "").strip()
        if not parent:
            break
        current = index.get((preset.category, parent.casefold()))
        if current is None:
            for category in CATEGORIES:
                current = index.get((category, parent.casefold()))
                if current is not None:
                    break
    merged: dict = {}
    for item in reversed(chain):
        merged.update(item.data)
    merged.pop("inherits", None)
    return merged


def _bed_size(data: dict) -> list[float] | None:
    area = data.get("printable_area") or data.get("bed_shape")
    if isinstance(area, list) and area:
        xs: list[float] = []
        ys: list[float] = []
        try:
            for point in area:
                x, y = str(point).lower().split("x", 1)
                xs.append(float(x))
                ys.append(float(y))
        except (ValueError, TypeError):
            xs = []
            ys = []
        if xs and ys:
            width = max(xs) - min(xs)
            depth = max(ys) - min(ys)
            if width > 0 and depth > 0:
                return [round(width, 1), round(depth, 1)]
    size = data.get("bed_size")
    if isinstance(size, list) and len(size) >= 2:
        try:
            return [float(size[0]), float(size[1])]
        except (TypeError, ValueError):
            return None
    return None


def _family_token(text: str) -> str:
    value = str(text or "").strip()
    if not value:
        return ""
    if "@" in value:
        tail = value.split("@", 1)[1].strip()
        parts = tail.split()
        if parts and parts[0].upper() in {"BBL", "SYSTEM", "BASE"} and len(parts) > 1:
            return parts[1]
        return parts[0] if parts else ""
    return ""


def _nozzle_token(text: str) -> str:
    match = re.search(r"(\d(?:\.\d)?)\s*nozzle", str(text), re.IGNORECASE)
    return match.group(1) if match else ""


def machine_info(preset: Preset, index: dict[tuple[str, str], Preset]) -> dict:
    data = resolve_preset(preset, index)
    default_process = str(data.get("default_print_profile") or "").strip()
    defaults = data.get("default_filament_profile") or []
    if isinstance(defaults, str):
        defaults = [defaults]
    family = (
        _family_token(default_process)
        or _family_token(preset.name)
        or _family_token(str(data.get("printer_model") or ""))
    )
    nozzle = data.get("nozzle_diameter")
    if isinstance(nozzle, list):
        nozzle = nozzle[0] if nozzle else ""
    bed = _bed_size(data)
    return {
        "family": family,
        "nozzle": str(nozzle or _nozzle_token(preset.name)),
        "bedMm": bed,
        "bedMmMin": min(bed) if bed else None,
        "defaultProcess": default_process,
        "defaultFilaments": [str(item) for item in defaults],
    }


def preset_summary(preset: Preset) -> dict:
    return {
        "name": preset.name,
        "path": str(preset.path),
        "source": preset.source,
        "family": _family_token(preset.name),
        "nozzle": _nozzle_token(preset.name),
    }


def _preset_payload(preset: Preset | None, info: dict | None = None) -> dict | None:
    if preset is None:
        return None
    payload = preset_summary(preset)
    if info:
        payload.update(
            {
                "family": info.get("family") or payload["family"],
                "nozzle": info.get("nozzle") or payload["nozzle"],
                "bedMm": info.get("bedMm"),
                "bedMmMin": info.get("bedMmMin"),
                "defaultProcess": info.get("defaultProcess"),
                "defaultFilaments": info.get("defaultFilaments"),
            }
        )
    return payload


def _machine_catalog(engine: Engine) -> tuple[list[Preset], dict[tuple[str, str], Preset], dict[str, dict]]:
    presets: list[Preset] = []
    seen: set[tuple[str, str]] = set()
    for path, source in _category_files(engine, "machine"):
        preset = _parse_preset(path, "machine", source)
        if preset is None:
            continue
        key = ("machine", preset.name.casefold())
        if key in seen:
            continue
        seen.add(key)
        presets.append(preset)
    index = _index_presets(presets)
    display = [preset for preset in presets if not preset.base]
    infos = {str(preset.path): machine_info(preset, index) for preset in display}
    display.sort(
        key=lambda preset: (SOURCE_ORDER.get(preset.source, 9), preset.name.casefold())
    )
    return display, index, infos


def _related_catalog(
    engine: Engine,
    category: str,
    family: str,
    nozzle: str = "",
) -> tuple[list[Preset], dict[tuple[str, str], Preset]]:
    family_key = family.casefold()
    nozzle_key = str(nozzle or "").strip()
    presets: list[Preset] = []
    seen: set[tuple[str, str]] = set()
    for path, source in _category_files(engine, category):
        stem = path.stem.casefold()
        if family_key and family_key not in stem and "@" in stem:
            continue
        preset_nozzle = _nozzle_token(stem)
        if nozzle_key and preset_nozzle and preset_nozzle != nozzle_key:
            continue
        preset = _parse_preset(path, category, source)
        if preset is None:
            continue
        key = (category, preset.name.casefold())
        if key in seen:
            continue
        seen.add(key)
        presets.append(preset)
    display = [preset for preset in presets if not preset.base]
    if category == "filament" and nozzle_key:
        chosen: dict[str, Preset] = {}
        for preset in display:
            key = preset.name.split("@", 1)[0].strip().casefold()
            current = chosen.get(key)
            current_nozzle = _nozzle_token(current.name) if current else ""
            if current is None or (
                _nozzle_token(preset.name) == nozzle_key and current_nozzle != nozzle_key
            ):
                chosen[key] = preset
        display = list(chosen.values())
    display.sort(
        key=lambda preset: (SOURCE_ORDER.get(preset.source, 9), preset.name.casefold())
    )
    return display, _index_presets(presets)


def _find_by_name(presets: list[Preset], name: str) -> Preset | None:
    wanted = str(name or "").casefold()
    if not wanted:
        return None
    for preset in presets:
        if preset.name.casefold() == wanted:
            return preset
    return None


def _find_by_path(presets: list[Preset], value: str | None) -> Preset | None:
    if not value:
        return None
    wanted = os.path.normcase(os.path.abspath(str(value)))
    for preset in presets:
        if os.path.normcase(os.path.abspath(str(preset.path))) == wanted:
            return preset
    return None


def _score_machine(
    machine: Preset,
    info: dict,
    user_processes: list[str],
) -> int:
    score = 0
    if machine.source == "user":
        score += 20
    if "0.4" in info["nozzle"] or "0.4" in machine.name:
        score += 10
    if info["defaultProcess"]:
        score += 8
    if info["defaultFilaments"]:
        score += 4
    family = info["family"].casefold()
    if family:
        matches = sum(1 for name in user_processes if family in name)
        score += min(matches, 6) * 20
    return score


def _default_machine(
    machines: list[Preset],
    infos: dict[str, dict],
    user_processes: list[str],
) -> tuple[Preset | None, dict]:
    best: tuple[int, str, Preset] | None = None
    for machine in machines:
        info = infos.get(str(machine.path)) or {}
        score = _score_machine(machine, info, user_processes)
        candidate = (score, machine.name.casefold(), machine)
        if best is None or (-candidate[0], candidate[1]) < (-best[0], best[1]):
            best = candidate
    if best is None:
        return None, {}
    return best[2], infos.get(str(best[2].path)) or {}


def _default_process(presets: list[Preset], info: dict) -> Preset | None:
    if not presets:
        return None
    exact = _find_by_name(presets, info.get("defaultProcess", ""))
    if exact is not None:
        return exact
    family = str(info.get("family") or "").casefold()
    scored: list[tuple[int, str, Preset]] = []
    for preset in presets:
        name = preset.name.casefold()
        score = 0
        if family and family in name:
            score += 20
        if "0.20mm" in name:
            score += 10
        if "standard" in name:
            score += 4
        if preset.source == "user":
            score += 6
        scored.append((score, name, preset))
    scored.sort(key=lambda item: (-item[0], item[1]))
    return scored[0][2]


def _default_filament(presets: list[Preset], info: dict) -> Preset | None:
    if not presets:
        return None
    for name in info.get("defaultFilaments") or []:
        exact = _find_by_name(presets, name)
        if exact is not None:
            return exact
    family = str(info.get("family") or "").casefold()
    scored: list[tuple[int, str, Preset]] = []
    for preset in presets:
        name = preset.name.casefold()
        score = 0
        if family and family in name:
            score += 20
        if "pla basic" in name:
            score += 12
        elif "pla" in name:
            score += 6
        if preset.source == "user":
            score += 4
        scored.append((score, name, preset))
    scored.sort(key=lambda item: (-item[0], item[1]))
    return scored[0][2]


def _user_process_stems(engine: Engine) -> list[str]:
    stems: list[str] = []
    for path, source in _category_files(engine, "process"):
        if source == "user":
            stems.append(path.stem.casefold())
    return stems


def _options_for_machine(
    engine: Engine,
    machine: Preset | None,
    machine_info_payload: dict,
    machine_index: dict[tuple[str, str], Preset],
) -> tuple[list[Preset], list[Preset], list[Preset], dict[tuple[str, str], Preset]]:
    family = str(machine_info_payload.get("family") or "")
    nozzle = str(machine_info_payload.get("nozzle") or "")
    process_display, process_index = _related_catalog(engine, "process", family, nozzle)
    filament_display, filament_index = _related_catalog(engine, "filament", family, nozzle)
    combined = dict(machine_index)
    combined.update(process_index)
    combined.update(filament_index)
    if machine is not None:
        machine_info_payload = machine_info(machine, combined)
    return process_display, filament_display, [machine] if machine else [], combined


def _resolve_engine(
    engine: Engine,
    settings: dict,
    include_options: bool = True,
) -> dict:
    machines, machine_index, infos = _machine_catalog(engine)
    stored = (settings.get("selections") or {}).get(engine.id) or {}
    machine = _find_by_path(machines, stored.get("machine"))
    if machine is None:
        machine, info = _default_machine(machines, infos, _user_process_stems(engine))
    else:
        info = infos.get(str(machine.path)) or machine_info(machine, machine_index)

    if not include_options:
        return {
            "engine": engine.id,
            "engineLabel": engine.label,
            "executable": " ".join(engine.command),
            "ready": False,
            "hint": "",
            "machine": _preset_payload(machine, info),
            "process": None,
            "filament": None,
            "overrides": normalize_overrides(settings.get("overrides")),
            "bedMm": info.get("bedMm"),
            "bedMmMin": info.get("bedMmMin"),
            "machines": [
                _preset_payload(item, infos.get(str(item.path)) or {}) for item in machines
            ],
            "processOptions": [],
            "filamentOptions": [],
        }

    processes, filaments, _, _ = _options_for_machine(engine, machine, info, machine_index)
    process = _find_by_path(processes, stored.get("process"))
    if process is None:
        process = _default_process(processes, info)
    filament = _find_by_path(filaments, stored.get("filament"))
    if filament is None:
        filament = _default_filament(filaments, info)

    ready = bool(machine and process and filament)
    hint = ""
    if not ready:
        hint = "未发现可用的切片预设，请先在切片器中创建机型、工艺和材料预设"
    return {
        "engine": engine.id,
        "engineLabel": engine.label,
        "executable": " ".join(engine.command),
        "ready": ready,
        "hint": hint,
        "machine": _preset_payload(machine, info),
        "process": _preset_payload(process),
        "filament": _preset_payload(filament),
        "overrides": normalize_overrides(settings.get("overrides")),
        "bedMm": info.get("bedMm"),
        "bedMmMin": info.get("bedMmMin"),
        "machines": [
            _preset_payload(item, infos.get(str(item.path)) or {}) for item in machines
        ],
        "processOptions": [preset_summary(item) for item in processes],
        "filamentOptions": [preset_summary(item) for item in filaments],
    }


def read_settings() -> dict:
    if not SETTINGS_PATH.is_file():
        return json.loads(json.dumps(DEFAULT_SETTINGS))
    try:
        stored = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return json.loads(json.dumps(DEFAULT_SETTINGS))
    settings = json.loads(json.dumps(DEFAULT_SETTINGS))
    if isinstance(stored, dict):
        settings["engine"] = str(stored.get("engine") or "")
        if isinstance(stored.get("selections"), dict):
            settings["selections"] = stored["selections"]
        if isinstance(stored.get("overrides"), dict):
            settings["overrides"] = {**DEFAULT_OVERRIDES, **stored["overrides"]}
    return settings


def write_settings(settings: dict) -> None:
    SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    temp_path = SETTINGS_PATH.with_suffix(".tmp")
    temp_path.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding="utf-8")
    temp_path.replace(SETTINGS_PATH)


def normalize_overrides(raw: dict | None) -> dict:
    result = dict(DEFAULT_OVERRIDES)
    if not isinstance(raw, dict):
        return result
    layer = raw.get("layerHeightMm")
    if layer not in (None, ""):
        try:
            value = float(layer)
        except (TypeError, ValueError) as error:
            raise ValueError("层高必须是数字") from error
        if not 0.04 <= value <= 1.0:
            raise ValueError("层高需在 0.04–1.0 mm 之间")
        result["layerHeightMm"] = round(value, 3)
    infill = raw.get("infillPct")
    if infill not in (None, ""):
        try:
            value = float(infill)
        except (TypeError, ValueError) as error:
            raise ValueError("填充必须是数字") from error
        if not 0 <= value <= 100:
            raise ValueError("填充需在 0–100% 之间")
        result["infillPct"] = round(value, 1)
    support = raw.get("support")
    if support is not None:
        if isinstance(support, bool):
            result["support"] = support
        elif isinstance(support, str) and support.lower() in {"1", "0", "true", "false"}:
            result["support"] = support.lower() in {"1", "true"}
        else:
            raise ValueError("支撑必须是布尔值")
    return result


def _no_engine_snapshot(settings: dict) -> dict:
    return {
        "engine": None,
        "engineLabel": "",
        "executable": "",
        "ready": False,
        "hint": "未检测到 OrcaSlicer 或 Bambu Studio；安装任一后刷新，或设置 KERF_ORCA / KERF_BAMBU",
        "machine": None,
        "process": None,
        "filament": None,
        "overrides": normalize_overrides(settings.get("overrides")),
        "bedMm": None,
        "bedMmMin": None,
        "machines": [],
        "processOptions": [],
        "filamentOptions": [],
    }


def resolve_selection(engines: list[Engine] | None = None) -> dict:
    engines = engines if engines is not None else discover_engines()
    settings = read_settings()
    if not engines:
        return _no_engine_snapshot(settings)
    engine = next((item for item in engines if item.id == settings.get("engine")), None)
    if engine is None:
        engine = engines[0]
    return _resolve_engine(engine, settings)


def catalog_payload() -> dict:
    settings = read_settings()
    engines = discover_engines()
    if not engines:
        return {"ok": True, "engines": [], "settings": _no_engine_snapshot(settings)}
    selected_engine = next(
        (engine for engine in engines if engine.id == settings.get("engine")),
        engines[0],
    )
    selected = _resolve_engine(selected_engine, settings)
    engine_payloads = []
    for engine in engines:
        options = (
            selected
            if engine.id == selected_engine.id
            else _resolve_engine(engine, settings, include_options=False)
        )
        engine_payloads.append(
            {
                "id": engine.id,
                "label": engine.label,
                "executable": " ".join(engine.command),
                "envConfigured": bool(
                    engine.id == "orca"
                    and os.environ.get("KERF_ORCA_SETTINGS", "").strip()
                    and os.environ.get("KERF_ORCA_FILAMENTS", "").strip()
                ),
                "machines": options["machines"],
            }
        )
    return {"ok": True, "engines": engine_payloads, "settings": selected}


def update_selection(payload: dict) -> dict:
    engines = discover_engines()
    if not engines:
        raise ValueError("未检测到可用的切片器")
    settings = read_settings()
    current = resolve_selection(engines)
    engine_id = str(payload.get("engine") or current.get("engine") or "").strip()
    engine = next((item for item in engines if item.id == engine_id), None)
    if engine is None:
        raise ValueError(f"切片器不可用：{engine_id or '未选择'}")

    machines, machine_index, infos = _machine_catalog(engine)
    stored = (settings.get("selections") or {}).get(engine.id) or {}
    machine_value = payload.get("machine")
    if machine_value is None:
        machine = _find_by_path(machines, stored.get("machine")) or _find_by_path(
            machines, (current.get("machine") or {}).get("path")
        )
        if machine is None:
            machine, _ = _default_machine(machines, infos, _user_process_stems(engine))
    elif str(machine_value).strip() == "":
        machine, _ = _default_machine(machines, infos, _user_process_stems(engine))
    else:
        machine = _find_by_path(machines, str(machine_value))
        if machine is None:
            raise ValueError("机型预设不存在或不属于当前切片器")

    info = infos.get(str(machine.path)) if machine else {}
    if not info and machine is not None:
        info = machine_info(machine, machine_index)
    processes, filaments, _, _ = _options_for_machine(engine, machine, info, machine_index)

    def pick(category: str, presets: list[Preset], fallback) -> Preset | None:
        value = payload.get(category)
        if value is None:
            return _find_by_path(presets, stored.get(category)) or fallback()
        if str(value).strip() == "":
            return fallback()
        preset = _find_by_path(presets, str(value))
        if preset is None:
            raise ValueError(f"{category} 预设不存在或不属于当前机型")
        return preset

    process = pick("process", processes, lambda: _default_process(processes, info))
    filament = pick("filament", filaments, lambda: _default_filament(filaments, info))
    overrides = normalize_overrides(
        payload.get("overrides") if "overrides" in payload else settings.get("overrides")
    )

    selection = {
        key: str(preset.path)
        for key, preset in (("machine", machine), ("process", process), ("filament", filament))
        if preset is not None
    }
    settings["engine"] = engine.id
    settings.setdefault("selections", {})[engine.id] = selection
    settings["overrides"] = overrides
    with _lock:
        write_settings(settings)
    return resolve_selection(engines)
