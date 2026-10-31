from __future__ import annotations

import argparse
import json
import sys

from bom import build_bom_rows


def generate_bom(
    parts: list[dict],
    purchased: list[dict],
    dirty: bool = False,
    include_purchased: bool = True,
) -> dict:
    """从渲染 bomItems + 装配实例生成 BOM 行，数量全部来自确定性计算。"""
    if dirty:
        return {
            "ok": False,
            "stage": "bom",
            "error": "模型有未渲染的改动",
            "hint": "先调用 render_model 重新渲染，或保存版本后再生成 BOM",
        }
    try:
        rows = build_bom_rows(parts, purchased, include_purchased=include_purchased)
    except Exception as error:
        return {
            "ok": False,
            "stage": "bom",
            "error": f"{type(error).__name__}: {error}",
            "hint": "parts/purchased 需要 name 与 qty 字段",
        }
    return {
        "ok": True,
        "rows": rows,
        "count": len(rows),
        "note": "数量来自 bom() 宏回显与装配实例，禁止估算",
    }


def main() -> int:
    from cli_io import configure_stdio

    configure_stdio()
    parser = argparse.ArgumentParser(description="从渲染结果生成 BOM 行（数量确定性计算，禁止估算）")
    parser.add_argument("--parts", required=True, help='JSON 数组，如 [{"name":"外壳","qty":1}]')
    parser.add_argument("--purchased", default="[]", help='JSON 数组，如 [{"name":"M3 内六角圆柱头螺钉","qty":4}]')
    parser.add_argument("--include-purchased", action="store_true", help="包含需采购项")
    args = parser.parse_args()

    result = generate_bom(
        json.loads(args.parts),
        json.loads(args.purchased),
        include_purchased=args.include_purchased,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
