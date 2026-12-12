# /// script
# Kerf 品牌标（四齿锯片徽章）上页面后的真浏览器走查
# verify: components/brand/KerfMark.tsx,components/shell/DevShell.tsx,app/globals.css,app/icon.png
#
# 为什么要有这个脚本：图形回归不能只看截图。这里直接在渲染出来的像素上取证：
# ① 左栏标的 viewBox / 黄盘是否仍接 --kerf-sun；
# ② 黄盘、黑锯片、盘外栏底色三处取样——底板或反色逻辑一漂移就红；
# ③ 明暗两套主题各测一遍，徽章本身必须保持同一套印色；
# ④ /icon.png 必须是 512 圆形、四角透明、无方形底板；
# ⑤ 16px ICO 必须同时保住黄盘和黑锯片。
#
# 跑法：python .qoder/walk_brand_mark.py
# ///
from __future__ import annotations

import io
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

REPO = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
assert NODE, "需要 node 在 PATH 里"

# viewBox="0 0 256 256" 以 meet 方式放进方形左栏标
VB_X, VB_Y, VB_W, VB_H = 0.0, 0.0, 256.0, 256.0
YELLOW = (242, 193, 78)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_http(url: str, timeout: int) -> None:
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3) as r:
                if r.status < 500:
                    return
                last = f"HTTP {r.status}"
        except Exception as exc:  # noqa: BLE001 - 轮询期任何异常都继续等
            last = repr(exc)
        time.sleep(0.5)
    raise RuntimeError(f"{url} 等超时：{last}")


def main() -> int:
    data_dir = Path(tempfile.mkdtemp(prefix="kerf-brand-data-"))
    shot_dir = Path(tempfile.mkdtemp(prefix="kerf-brand-shots-"))
    web_port = free_port()
    problems: list[str] = []
    checks = 0

    def check(name: str, passed: bool, detail: str = "") -> bool:
        nonlocal checks
        checks += 1
        print(f"{'ok  ' if passed else 'x   '} {name}" + (f" → {detail}" if not passed and detail else ""))
        if not passed:
            problems.append(name)
        return passed

    web = subprocess.Popen(
        [NODE, str(REPO / "node_modules" / "next" / "dist" / "bin" / "next"),
         "dev", "-p", str(web_port)],
        cwd=str(REPO),
        env={**os.environ,
             "KERF_DATA_DIR": str(data_dir),
             "NEXT_DIST_DIR": ".next-walk",
             "NEXT_TELEMETRY_DISABLED": "1"},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        base = f"http://127.0.0.1:{web_port}"
        wait_http(f"{base}/dev/preview", 240)

        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            browser = p.chromium.launch(channel="msedge", headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900},
                                    device_scale_factor=2)
            page_errors: list[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            samples: dict[str, tuple[tuple[int, int, int], tuple[int, int, int]]] = {}

            for theme in ("dark", "light"):
                page.goto(f"{base}/dev/preview", wait_until="networkidle", timeout=120_000)
                page.evaluate("(t) => { document.documentElement.dataset.theme = t; }", theme)
                page.wait_for_timeout(250)

                mark = page.locator("aside a[title='KERF'] svg").first
                check(f"[{theme}] 左栏标存在", mark.count() == 1)
                box = mark.bounding_box()
                vb = mark.get_attribute("viewBox")
                check(f"[{theme}] viewBox 是徽章骨架", vb == "0 0 256 256", str(vb))

                disc_fill = page.evaluate(
                    """() => {
                        const c = document.querySelector("aside a[title='KERF'] svg circle");
                        return c ? getComputedStyle(c).fill : null;
                    }"""
                )
                check(f"[{theme}] 黄盘走 --kerf-sun 品牌黄",
                      disc_fill in {"rgb(242, 193, 78)", "srgb 242 193 78"}, str(disc_fill))
                blade_fill = page.evaluate(
                    """() => {
                        const p = document.querySelector("aside a[title='KERF'] svg path");
                        return p ? getComputedStyle(p).fill : null;
                    }"""
                )
                check(f"[{theme}] 锯片固定为黑色", blade_fill == "rgb(0, 0, 0)", str(blade_fill))

                # 把 SVG 用户坐标映射到该元素截图内的像素（meet + 居中留边）
                from PIL import Image

                scale = min(box["width"] / VB_W, box["height"] / VB_H)
                pad_x = (box["width"] - VB_W * scale) / 2
                pad_y = (box["height"] - VB_H * scale) / 2
                shot = Image.open(io.BytesIO(
                    page.screenshot(clip={"x": box["x"], "y": box["y"],
                                          "width": box["width"], "height": box["height"]})
                )).convert("RGB")
                DPR = shot.width / box["width"]

                def probe(ux: float, uy: float) -> tuple[int, int, int]:
                    ox = min(max(int(round((pad_x + (ux - VB_X) * scale) * DPR)), 0), shot.width - 1)
                    oy = min(max(int(round((pad_y + (uy - VB_Y) * scale) * DPR)), 0), shot.height - 1)
                    return shot.getpixel((ox, oy))

                corner = probe(6.0, 6.0)      # 圆外 = 栏底色，证明没有方形底板
                disc = probe(128.0, 36.0)     # 黄盘顶部 = 品牌黄
                blade = probe(128.0, 128.0)   # 中心 = 锯片实体
                check(f"[{theme}] 徽章外没有底板",
                      corner != disc and corner != YELLOW,
                      f"corner={corner} disc={disc}")
                check(f"[{theme}] 黄盘与黑锯片都真实渲染",
                      disc == YELLOW and blade == (0, 0, 0),
                      f"disc={disc} blade={blade}")
                samples[theme] = (disc, blade)
                page.screenshot(path=str(shot_dir / f"rail_{theme}.png"),
                                clip={"x": 0, "y": 0, "width": 120, "height": 420})

            check("徽章印色不随主题变化",
                  samples.get("dark") == samples.get("light") == (YELLOW, (0, 0, 0)),
                  f"dark={samples.get('dark')} light={samples.get('light')}")
            check("无页面异常", not page_errors, "; ".join(page_errors[:2]))
            browser.close()

        raw = urllib.request.urlopen(f"{base}/icon.png", timeout=15).read()
        from PIL import Image
        icon = Image.open(io.BytesIO(raw)).convert("RGBA")
        colors = icon.convert("RGB").getcolors(maxcolors=1 << 16) or []
        yellow = any(abs(r - 242) < 12 and abs(g - 193) < 12 and abs(b - 78) < 16
                     for _count, (r, g, b) in colors)
        check("icon.png 512 且含品牌黄", icon.size == (512, 512) and yellow,
              f"{icon.size} yellow={yellow}")
        alpha = icon.getchannel("A")
        opaque = sum(alpha.histogram()[129:]) / (icon.width * icon.height)
        check("512px 图标是圆形而非方形底板",
              alpha.getpixel((0, 0)) == 0 and alpha.getpixel((256, 256)) == 255
              and 0.67 < opaque < 0.71,
              f"corner={alpha.getpixel((0, 0))} center={alpha.getpixel((256, 256))} "
              f"opaque={opaque:.3f}")

        svg_names = (
            "kerf-app-icon.svg", "kerf-app-icon-white.svg",
            "kerf-app-icon-small.svg", "kerf-app-icon-small-white.svg",
            "kerf-logo-icon.svg", "kerf-logo-icon-white.svg",
            "kerf-logo-stacked.svg", "kerf-logo-stacked-white.svg",
            "kerf-mark.svg", "kerf-mark-white.svg",
            "kerf-mark-small.svg", "kerf-mark-small-white.svg",
        )
        for name in svg_names:
            svg = (REPO / "assets" / "logo" / name).read_text(encoding="utf-8")
            check(f"{name} 是圆形徽章且无矩形底板",
                  "<rect" not in svg and 'r="120.00"' in svg and "url(#" not in svg,
                  "rect/mask 仍在" if "<rect" in svg or "url(#" in svg else "disc 不是 120")

        app_svg = (REPO / "assets" / "icon.svg").read_text(encoding="utf-8")
        small_svg = (REPO / "assets" / "logo" / "kerf-app-icon-small.svg").read_text(encoding="utf-8")
        check("主图标使用四齿锯片",
              "M 20.00 140.38" in app_svg and "M112 66" not in app_svg)
        check("微图标使用两齿微标",
              "M 20.00 137.40" in small_svg and "M112 66" not in small_svg)

        with Image.open(REPO / "assets" / "kerf.ico") as ico:
            ico.size = (16, 16)
            small_icon = ico.convert("RGBA")
        small_colors = small_icon.getcolors(maxcolors=1 << 16) or []
        small_yellow = sum(count for count, (r, g, b, a) in small_colors
                           if a > 128 and abs(r - 242) < 12 and abs(g - 193) < 12 and abs(b - 78) < 16)
        small_black = sum(count for count, (r, g, b, a) in small_colors
                          if a > 128 and r < 30 and g < 30 and b < 30)
        check("16px ICO 保住黄盘与黑锯片",
              small_icon.size == (16, 16) and small_yellow >= 20 and small_black >= 8
              and small_icon.getpixel((0, 0))[3] == 0,
              f"yellow={small_yellow} black={small_black}")

    finally:
        web.terminate()
        try:
            web.wait(timeout=10)
        except subprocess.TimeoutExpired:
            web.kill()

    print(f"\n{checks} 项断言，{len(problems)} 项失败")
    if problems:
        print("失败：" + "；".join(problems))
    print(f"截图：{shot_dir}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
