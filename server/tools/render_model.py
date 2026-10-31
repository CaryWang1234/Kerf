from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from geometry import inspect
from kernels import scad


def render_model(
    kernel: str,
    src: str,
    params: dict[str, float] | None = None,
    with_images: bool = True,
) -> dict:
    """渲染建模源码为 mesh + 三视图 + 几何报告。

    前置检查：
      - 标准件必须通过 lookup_fastener 查询尺寸，禁止凭记忆写螺丝/轴承参数
      - 所有标准件必须用 bom() 宏包裹（P4：未包裹的标准件不会进 BOM）
      - 参数必须来自 // [min:max]，不要用魔法数字

    禁止行为：
      - 不要在一次调用里渲染超过 1 个模型
      - 不要把非 scad 内核伪装成可用；b123d/bpy 在 P1 未实现

    返回 report 若 manifold=false 或 minWallMm<0.8，必须修改 src 后重渲，不要直接交付。
    """
    if kernel != "scad":
        return {
            "ok": False,
            "stage": "precheck",
            "error": f"内核 {kernel} 在 P1 未实现",
            "hint": "当前只支持 scad；b123d / bpy 留到 P5",
            "stderrTail": "",
        }

    try:
        result = scad.render(src, params or {}, with_images=with_images)
    except scad.KernelError as error:
        return {
            "ok": False,
            "stage": error.stage,
            "error": error.message,
            "stderrTail": error.stderr_tail,
            "hint": error.hint,
        }
    except Exception as error:  # 未预期错误也要结构化
        return {
            "ok": False,
            "stage": "render",
            "error": f"{type(error).__name__}: {error}",
            "stderrTail": "",
            "hint": "检查 OpenSCAD 输出与源码",
        }

    report = inspect.report_from_payload(
        result["mesh"]["positions"], result["mesh"]["indices"]
    )
    return {
        "ok": True,
        "kernel": "scad",
        "mesh": result["mesh"],
        "images": result["images"],
        "imageWarning": result["imageWarning"],
        "bomItems": result.get("bomItems", []),
        "report": report,
        "boundsMm": result["boundsMm"],
        "durationMs": result["durationMs"],
        "stderrTail": result["stderrTail"],
    }


def main() -> int:
    from cli_io import configure_stdio

    configure_stdio()
    parser = argparse.ArgumentParser(description="渲染 OpenSCAD 源码并输出 mesh / 三视图 / 几何报告")
    parser.add_argument("--src", help="OpenSCAD 源文件；缺省从 stdin 读取")
    parser.add_argument("--param", action="append", default=[], help="覆盖参数，格式 NAME=VALUE，可重复")
    parser.add_argument("--no-images", action="store_true", help="不生成三视图")
    parser.add_argument("--summary-only", action="store_true", help="不输出 mesh 数组，只输出报告与摘要")
    args = parser.parse_args()

    source = Path(args.src).read_text(encoding="utf-8") if args.src else sys.stdin.read()
    params: dict[str, float] = {}
    for item in args.param:
        if "=" not in item:
            parser.error(f"--param 需要 NAME=VALUE，收到 {item}")
        name, raw = item.split("=", 1)
        params[name] = float(raw)

    result = render_model("scad", source, params, with_images=not args.no_images)
    if args.summary_only and result.get("ok"):
        result = {
            **result,
            "mesh": {
                "positions": f"<{len(result['mesh']['positions'])} 个 float>",
                "indices": f"<{len(result['mesh']['indices'])} 个 int>",
            },
            "images": f"<{len(result['images'])} 张>",
        }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
