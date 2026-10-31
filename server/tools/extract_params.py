from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ASSIGNMENT = re.compile(r"^(?P<indent>\s*)(?P<name>[A-Za-z_]\w*)\s*=\s*(?P<value>-?\d+(?:\.\d+)?)\s*;")
RANGE = re.compile(
    r"//\s*\[\s*(?P<min>-?\d+(?:\.\d+)?)\s*:\s*(?P<max>-?\d+(?:\.\d+)?)"
    r"(?:\s*:\s*(?P<step>-?\d+(?:\.\d+)?))?\s*\]"
)


def _default_step(low: float, high: float) -> float:
    span = abs(high - low)
    for step in (0.01, 0.05, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0):
        if span / step <= 200:
            return step
    return 10.0


def extract_params(source: str) -> list[dict]:
    params: list[dict] = []
    for line_number, line in enumerate(source.splitlines(), start=1):
        assignment = ASSIGNMENT.match(line)
        if not assignment:
            continue
        range_match = RANGE.search(line)
        if not range_match:
            continue
        low = float(range_match.group("min"))
        high = float(range_match.group("max"))
        if high <= low:
            continue
        step = float(range_match.group("step")) if range_match.group("step") else _default_step(low, high)
        params.append(
            {
                "name": assignment.group("name"),
                "value": float(assignment.group("value")),
                "min": low,
                "max": high,
                "step": step,
                "line": line_number,
            }
        )
    return params


def rewrite_param(source: str, name: str, value: float) -> str:
    lines = source.splitlines(keepends=True)
    pattern = re.compile(rf"^(\s*{re.escape(name)}\s*=\s*)(-?\d+(?:\.\d+)?)(\s*;.*)$")
    for index, line in enumerate(lines):
        newline = "\n" if line.endswith("\n") else ""
        body = line[:-1] if newline else line
        match = pattern.match(body)
        if match:
            lines[index] = f"{match.group(1)}{float(value):g}{match.group(3)}{newline}"
            return "".join(lines)
    raise ValueError(f"参数不存在：{name}")


def main() -> int:
    from cli_io import configure_stdio

    configure_stdio()
    parser = argparse.ArgumentParser(description="解析 OpenSCAD 源码中的 // [min:max] 参数注解")
    parser.add_argument("--src", help="OpenSCAD 源文件路径；缺省从 stdin 读取")
    args = parser.parse_args()
    source = Path(args.src).read_text(encoding="utf-8") if args.src else sys.stdin.read()
    print(json.dumps({"ok": True, "params": extract_params(source)}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
