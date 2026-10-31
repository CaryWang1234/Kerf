from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from config import ASSETS_DIR

DATA_PATH = ASSETS_DIR / "fasteners.json"
SPEC_PATTERN = re.compile(r"^[Mm](?P<size>\d+(?:\.\d+)?)(?:[Xx](?P<length>\d+(?:\.\d+)?))?$")


def _load() -> dict:
    return json.loads(DATA_PATH.read_text(encoding="utf-8"))


def lookup_fastener(family: str, spec: str) -> dict:
    data = _load()
    families = data.get("families", {})
    family_data = families.get(family)
    if family_data is None:
        return {
            "ok": False,
            "stage": "lookup",
            "error": f"未知标准件族：{family}",
            "hint": "P1 仅支持 socket_head_cap（ISO 4762）",
        }

    match = SPEC_PATTERN.match(spec.strip())
    if not match:
        return {
            "ok": False,
            "stage": "lookup",
            "error": f"无法解析规格：{spec}",
            "hint": "使用 M3x8 或 M3 格式",
        }

    size_key = f"M{float(match.group('size')):g}"
    size_data = family_data["sizes"].get(size_key)
    if size_data is None:
        return {
            "ok": False,
            "stage": "lookup",
            "error": f"没有 {size_key} 的标准数据",
            "hint": f"可用规格：{'、'.join(family_data['sizes'].keys())}",
        }

    length = float(match.group("length")) if match.group("length") else None
    thread_length = size_data["threadLengthMm"]
    if length is not None:
        thread_length = min(length, size_data["threadLengthMm"])

    return {
        "ok": True,
        "family": family,
        "familyName": family_data["name"],
        "standard": family_data["standard"],
        "spec": {
            "size": size_key,
            "lengthMm": length,
            "threadPitchMm": size_data["threadPitchMm"],
            "headDiameterMm": size_data["headDiameterMm"],
            "headHeightMm": size_data["headHeightMm"],
            "hexSocketMm": size_data["hexSocketMm"],
            "threadLengthMm": thread_length,
            "tMinMm": size_data["tMinMm"],
        },
        "sources": data["sources"],
        "updatedAt": data["updatedAt"],
    }


def main() -> int:
    from cli_io import configure_stdio

    configure_stdio()
    parser = argparse.ArgumentParser(description="查询标准件真实尺寸（禁止凭记忆填参数）")
    parser.add_argument("--family", default="socket_head_cap", help="标准件族，P1 仅 socket_head_cap")
    parser.add_argument("--spec", required=True, help="规格，例如 M3x8")
    args = parser.parse_args()
    print(json.dumps(lookup_fastener(args.family, args.spec), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
