"""切片覆盖参数的封闭清单（CLAUDE.md §6.6）。

一张表派生所有下游：默认值、服务端校验、写进引擎预设的键名、`slicer_settings` 的工具描述、
`GET /api/slicers` 下发给界面的 `overrideSpecs`。加参数只改这里——界面和 AI 都不许再写第二份，
否则就是 §6.5 规则 2 禁掉的东西。

`verified` 记录「这个引擎的键名我们在本机真实预设里核实过」。未核实的引擎一律丢弃该键并在
切片结果里回显，不静默写一个可能不存在的键（写进 JSON ≠ 引擎认这个键）。
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class OverrideParam:
    key: str
    label: str
    kind: str
    keys: dict[str, str]
    verified: tuple[str, ...]
    minimum: float | None = None
    maximum: float | None = None
    step: float | None = None
    integer: bool = False
    unit: str = ""
    ini_suffix: str = ""
    options: tuple[str, ...] = ()
    option_labels: dict[str, str] = field(default_factory=dict)
    primary: bool = False

    def range_text(self) -> str:
        """校验失败文案，由本表生成——前端不许再手抄一遍数字。"""
        if self.kind == "bool":
            return f"{self.label}必须是布尔值"
        if self.kind == "enum":
            return f"{self.label}只能是 {' / '.join(self.options)}"
        return f"{self.label}需在 {self.bounds_text()} 之间"

    def bounds_text(self) -> str:
        low = _number_text(self.minimum)
        high = _number_text(self.maximum)
        if not self.unit:
            return f"{low}–{high}"
        gap = " " if self.unit == "mm" else ""
        return f"{low}–{high}{gap}{self.unit}"

    def engine_key(self, engine_id: str) -> str | None:
        if engine_id not in self.verified:
            return None
        return self.keys.get(engine_id)

    def ini_value(self, value: object) -> str:
        if self.kind == "bool":
            return "1" if bool(value) else "0"
        if self.kind == "enum":
            return str(value)
        return f"{float(value):g}{self.ini_suffix}"

    def spec(self, engine_id: str) -> dict:
        return {
            "key": self.key,
            "label": self.label,
            "kind": self.kind,
            "min": self.minimum,
            "max": self.maximum,
            "step": self.step,
            "integer": self.integer,
            "unit": self.unit,
            "options": list(self.options),
            "optionLabels": dict(self.option_labels),
            "primary": self.primary,
            "applies": self.engine_key(engine_id) is not None,
            "rangeText": self.range_text(),
        }


def _number_text(value: float | int | None) -> str:
    """界面上显示的范围文案。整数边界不补小数点，浮点边界保留一位小数（0.04–1.0 mm）。"""
    if value is None:
        return ""
    if isinstance(value, int):
        return str(value)
    if float(value).is_integer():
        return f"{float(value):.1f}"
    return f"{value:g}"


PARAMS: tuple[OverrideParam, ...] = (
    OverrideParam(
        key="layerHeightMm",
        label="层高",
        kind="number",
        minimum=0.04,
        maximum=1.0,
        step=0.01,
        unit="mm",
        keys={"bambu": "layer_height", "orca": "layer_height"},
        verified=("bambu", "orca"),
        primary=True,
    ),
    OverrideParam(
        key="infillPct",
        label="填充",
        kind="number",
        minimum=0,
        maximum=100,
        step=1,
        unit="%",
        ini_suffix="%",
        keys={"bambu": "sparse_infill_density", "orca": "sparse_infill_density"},
        verified=("bambu", "orca"),
        primary=True,
    ),
    OverrideParam(
        key="support",
        label="支撑",
        kind="bool",
        keys={"bambu": "enable_support", "orca": "enable_support"},
        verified=("bambu", "orca"),
        primary=True,
    ),
    OverrideParam(
        key="wallLoops",
        label="壁数",
        kind="number",
        minimum=1,
        maximum=8,
        step=1,
        integer=True,
        keys={"bambu": "wall_loops", "orca": "wall_loop_count"},
        verified=("bambu",),
        primary=True,
    ),
    OverrideParam(
        key="firstLayerHeightMm",
        label="首层层高",
        kind="number",
        minimum=0.04,
        maximum=1.0,
        step=0.01,
        unit="mm",
        keys={"bambu": "initial_layer_print_height", "orca": "first_layer_height"},
        verified=("bambu",),
    ),
    OverrideParam(
        key="topShellLayers",
        label="顶壳层数",
        kind="number",
        minimum=1,
        maximum=20,
        step=1,
        integer=True,
        keys={"bambu": "top_shell_layers", "orca": "top_surface_layers"},
        verified=("bambu",),
    ),
    OverrideParam(
        key="bottomShellLayers",
        label="底壳层数",
        kind="number",
        minimum=1,
        maximum=20,
        step=1,
        integer=True,
        keys={"bambu": "bottom_shell_layers", "orca": "bottom_surface_layers"},
        verified=("bambu",),
    ),
    OverrideParam(
        key="supportThresholdAngle",
        label="支撑触发角度",
        kind="number",
        minimum=10,
        maximum=80,
        step=1,
        integer=True,
        unit="°",
        keys={"bambu": "support_threshold_angle", "orca": "support_threshold_angle"},
        verified=("bambu",),
    ),
    OverrideParam(
        key="supportStyle",
        label="支撑样式",
        kind="enum",
        options=("default", "tree_slim"),
        option_labels={"default": "默认", "tree_slim": "树形（细）"},
        keys={"bambu": "support_style", "orca": "support_style"},
        verified=("bambu",),
    ),
    OverrideParam(
        key="brimWidthMm",
        label="Brim 宽度",
        kind="number",
        minimum=0,
        maximum=30,
        step=0.5,
        unit="mm",
        keys={"bambu": "brim_width", "orca": "brim_width"},
        verified=("bambu",),
    ),
)

BY_KEY: dict[str, OverrideParam] = {param.key: param for param in PARAMS}
DEFAULT_OVERRIDES: dict[str, None] = {param.key: None for param in PARAMS}


def normalize_overrides(raw: dict | None) -> dict:
    """按表校验：越界与错类型直接 ValueError，绝不夹取或静默忽略。"""
    result = dict(DEFAULT_OVERRIDES)
    if not isinstance(raw, dict):
        return result
    for name, value in raw.items():
        param = BY_KEY.get(name)
        if param is None:
            continue
        if value is None or value == "":
            continue
        result[name] = _coerce(param, value)
    return result


def _coerce(param: OverrideParam, value: object) -> object:
    if param.kind == "bool":
        if isinstance(value, bool):
            return value
        if isinstance(value, str) and value.lower() in {"1", "0", "true", "false"}:
            return value.lower() in {"1", "true"}
        raise ValueError(param.range_text())
    if param.kind == "enum":
        text = str(value)
        if text not in param.options:
            raise ValueError(param.range_text())
        return text
    try:
        number = float(value)
    except (TypeError, ValueError) as error:
        raise ValueError(param.range_text()) from error
    if param.minimum is not None and number < param.minimum:
        raise ValueError(param.range_text())
    if param.maximum is not None and number > param.maximum:
        raise ValueError(param.range_text())
    if param.integer:
        if not float(number).is_integer():
            raise ValueError(f"{param.label}必须是整数")
        return int(number)
    return round(number, 3)


def apply(overrides: dict, engine_id: str) -> tuple[dict[str, str], list[str], list[str]]:
    """逻辑参数 → 该引擎的 ini 键；返回 (ini 覆盖, 已应用逻辑名, 被丢弃逻辑名)。"""
    ini: dict[str, str] = {}
    applied: list[str] = []
    dropped: list[str] = []
    for param in PARAMS:
        value = overrides.get(param.key)
        if value is None:
            continue
        key = param.engine_key(engine_id)
        if key is None:
            dropped.append(param.key)
            continue
        ini[key] = param.ini_value(value)
        applied.append(param.key)
    return ini, applied, dropped


def specs(engine_id: str | None) -> list[dict]:
    return [param.spec(engine_id or "") for param in PARAMS]


def overrides_description(engine_id: str | None = None) -> str:
    """AI 工具描述：与界面同一张表，模型看到的范围不会和界面上的不一致。"""
    parts = []
    for param in PARAMS:
        if engine_id and param.engine_key(engine_id) is None:
            continue
        if param.kind == "bool":
            detail = "true/false"
        elif param.kind == "enum":
            detail = "/".join(param.options)
        else:
            detail = param.bounds_text()
        parts.append(f"{param.key}({param.label} {detail})")
    return (
        "可覆盖项：" + "、".join(parts) + "；null 表示跟随预设，未列出的键会被忽略"
    )
