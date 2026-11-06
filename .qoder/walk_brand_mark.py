# /// script
# Kerf 品牌标（02/04）上页面后的真浏览器走查
# verify: components/brand/KerfMark.tsx,components/shell/DevShell.tsx,app/globals.css,app/icon.png
#
# 为什么要有这个脚本：上一轮生成 SVG 时我把 mask="url(#kerf)" 写成了 url(kerf)，
# 图形照样渲染但遮罩完全失效——只看截图很容易漏。所以这里不看"像不像"，
# 直接在渲染出来的像素上取证：
# ① 左栏标的 viewBox / 太阳的计算色（证明 --kerf-sun token 真的接上了）；
# ② 锯缝位置必须是栏底色、缝下方必须是标的墨色——遮罩一失效这条就红；
# ③ 明暗两套主题各测一遍，反色不许改变图形；
# ④ /icon.png 必须是 512×512 的 PNG 且带品牌黄。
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

# viewBox="20 38 188 204" 以 meet 方式进 30x30 盒子后的映射
VB_X, VB_Y, VB_W, VB_H = 20.0, 38.0, 188.0, 204.0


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

            for theme in ("dark", "light"):
                page.goto(f"{base}/dev/preview", wait_until="networkidle", timeout=120_000)
                page.evaluate("(t) => { document.documentElement.dataset.theme = t; }", theme)
                page.wait_for_timeout(250)

                mark = page.locator("aside a[title='KERF'] svg").first
                check(f"[{theme}] 左栏标存在", mark.count() == 1)
                box = mark.bounding_box()
                vb = mark.get_attribute("viewBox")
                check(f"[{theme}] viewBox 是新骨架", vb == "20 38 188 204", str(vb))

                sun_fill = page.evaluate(
                    """() => {
                        const c = document.querySelector("aside a[title='KERF'] svg circle");
                        return c ? getComputedStyle(c).fill : null;
                    }"""
                )
                check(f"[{theme}] 太阳走 --kerf-sun 品牌黄",
                      sun_fill in {"rgb(242, 193, 78)", "srgb 242 193 78"}, str(sun_fill))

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

                tile = probe(60.0, 60.0)     # 标的外侧 = 栏底（反色块）
                body = probe(90.0, 180.0)    # 切口下方的实体面（离切口 36 个单位，避开抗锯齿）
                kerf = probe(100.0, 109.0)   # 切口上方 = 必须被遮罩挖穿
                seam = probe(112.0, 200.0)   # 正面立缝 = 同样必须被遮罩挖穿
                check(f"[{theme}] 遮罩真的挖穿了锯缝",
                      kerf == tile and seam == tile and body != tile,
                      f"tile={tile} kerf={kerf} seam={seam} body={body}")
                check(f"[{theme}] 墨色随主题反色",
                      (body == (0, 0, 0)) if theme == "dark" else (body != (0, 0, 0)),
                      f"body={body}")
                page.screenshot(path=str(shot_dir / f"rail_{theme}.png"),
                                clip={"x": 0, "y": 0, "width": 120, "height": 420})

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
