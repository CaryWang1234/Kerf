# /// script
# Kerf 项目 + 流程线走查（刷新不丢、demo 兜底已删、步骤状态跟着数据走）
# verify: lib/workbench.ts,lib/project/codec.ts,lib/sidecar/client.ts,server/projects.py,
#         server/main.py,components/shell/DevShell.tsx,app/dev/preview/page.tsx,
#         app/dev/model/page.tsx,app/dev/print/page.tsx
#
# 为什么需要这个脚本：这轮改的是「页面各自演示」→「一个项目一条流程」，
# 关键事实只有真浏览器能证：
# ① 首次打开自动开一个空项目并落盘，页面不再自己灌示例（新项目 MESH 必须是 —）；
# ② 导入后项目自动按文件名命名，步骤 1 的状态和「下一步」跟着变；
# ③ 整页刷新（page.reload）后项目、零件、名称都回来——这是 store 单例做不到的；
# ④ 新建项目 → 空状态 + 缺零件提示；从最近项目打开 → 零件恢复；
# ⑤ 改名后刷新仍是新名字；菜单里能看到最近项目；
# ⑥ 复制项目先落盘再另存，副本保留装配且原项目不变；失败不导航并显示原因。
#
# 跑法：python .qoder/walk_project_flow.py
# ///
from __future__ import annotations

import json
import os
import re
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
SAMPLE = REPO / "samples" / "cube-10mm.stl"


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
        except Exception as exc:  # noqa: BLE001
            last = repr(exc)
        time.sleep(0.5)
    raise RuntimeError(f"{url} 等超时：{last}")


def main() -> int:
    data_dir = Path(tempfile.mkdtemp(prefix="kerf-project-data-"))
    shot_dir = Path(tempfile.mkdtemp(prefix="kerf-project-shots-"))
    sidecar_port, web_port = free_port(), free_port()
    problems: list[str] = []
    checks = 0

    def check(name: str, passed: bool, detail: str = "") -> bool:
        nonlocal checks
        checks += 1
        print(f"{'ok  ' if passed else 'x   '} {name}" + (f" → {detail}" if not passed and detail else ""))
        if not passed:
            problems.append(name)
        return passed

    sidecar = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1",
         "--port", str(sidecar_port), "--log-level", "warning"],
        cwd=str(REPO / "server"),
        env={**os.environ, "KERF_DATA_DIR": str(data_dir), "PYTHONIOENCODING": "utf-8"},
    )
    web = subprocess.Popen(
        [NODE, str(REPO / "node_modules" / "next" / "dist" / "bin" / "next"),
         "dev", "-p", str(web_port)],
        cwd=str(REPO),
        env={**os.environ,
             "KERF_DATA_DIR": str(data_dir),
             "NEXT_DIST_DIR": ".next-walk",
             "NEXT_PUBLIC_SIDECAR_URL": f"http://127.0.0.1:{sidecar_port}",
             "NEXT_TELEMETRY_DISABLED": "1"},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        wait_http(f"http://127.0.0.1:{sidecar_port}/api/slicers", 60)
        base = f"http://127.0.0.1:{web_port}"
        wait_http(f"{base}/dev/preview", 240)

        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            browser = p.chromium.launch(channel="msedge", headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page_errors: list[str] = []
            marker = {"at": "start"}

            def mark(text: str) -> None:
                marker["at"] = text

            page.on(
                "pageerror",
                lambda e: page_errors.append(
                    f"[{marker['at']} @ {page.url.rsplit('/', 1)[-1]}] {e} :: "
                    f"{getattr(e, 'stack', '')[:700]}"
                ),
            )

            def header(page) -> str:
                return page.locator("header.h-14").inner_text()

            def chip(page) -> str:
                return page.locator("header.h-14 button[title^='项目']").inner_text()

            def rail(page) -> str:
                return page.locator("aside").first.inner_text()

            def footer(page) -> str:
                return page.locator("footer.h-7").inner_text()

            def wait_saved(page, timeout: float = 30) -> None:
                deadline = time.time() + timeout
                while time.time() < deadline:
                    if "已保存" in chip(page):
                        return
                    time.sleep(0.2)
                raise AssertionError(f"等自动保存超时：{chip(page)!r}")

            def project_files() -> list[Path]:
                return sorted((data_dir / "projects").glob("*.json"))

            page.goto(f"{base}/dev/preview", wait_until="networkidle", timeout=120_000)

            # ① 首次打开：自动开空项目，不灌 demo
            page.wait_for_selector("text=把一个零件带进项目", timeout=60_000)
            wait_saved(page)
            check("P1 首次打开自动创建一个空项目", "未命名项目" in chip(page), chip(page))
            check("P2 项目已落盘（data/projects 有 json + index）",
                  len(project_files()) >= 2, str([f.name for f in project_files()]))
            check("P3 新项目不自动生成零件（脚注没有 TRI）", "TRI" not in footer(page), footer(page))
            check("P4 步骤 1 提示选文件或示例 / 步骤 3 标缺零件",
                  "选文件或用示例" in rail(page) and "缺零件" in rail(page),
                  rail(page).replace("\n", " ")[:140])

            # 壳层使用说明：空状态之外还有一处随时可查的三步流程
            page.get_by_role("button", name="使用说明").click()
            page.wait_for_selector("text=从零件到可打印的文件", timeout=10_000)
            check("P4b 使用说明列出三步产出",
                  page.locator("text=摆上热床、切片").count() >= 1)
            page.keyboard.press("Escape")
            page.wait_for_selector("text=从零件到可打印的文件", state="hidden", timeout=10_000)
            check("P4c Esc 收起使用说明", True)

            # ② 导入：项目自动命名，步骤状态与下一步出现
            mark("import")
            page.set_input_files("input[type=file]", str(SAMPLE))
            page.wait_for_selector("text=BOUNDING BOX", timeout=60_000)
            page.wait_for_function(
                "() => document.querySelector('header.h-14')?.innerText.includes('cube-10mm')",
                timeout=60_000,
            )
            check("P5 导入后项目按文件名命名", "cube-10mm" in chip(page), chip(page))
            check("P6 步骤 1 显示导入件名称", "cube-10mm" in rail(page),
                  rail(page).replace("\n", " ")[:160])
            check("P7 下一步 CTA 指向建模 / 检查",
                  page.locator("aside a", has_text="下一步：建模 / 检查").count() == 1)

            # 有零件后帮助面板不该再提供「用示例替换」，而是换零件入口
            page.get_by_role("button", name="使用说明").click()
            page.wait_for_selector("text=导入另一个零件", timeout=10_000)
            page.keyboard.press("Escape")
            page.wait_for_selector("text=从零件到可打印的文件", state="hidden", timeout=10_000)
            check("P7b 有零件时帮助切到导入入口", True)
            wait_saved(page)

            # ③ 整页刷新：项目、零件、名称都回来
            mark("reload")
            page.reload(wait_until="networkidle", timeout=120_000)
            page.wait_for_selector("text=BOUNDING BOX", timeout=120_000)
            check("P8 刷新后零件恢复（不再随刷新清空）", True)
            check("P9 刷新后项目名仍在", "cube-10mm" in chip(page), chip(page))
            check("P10 刷新后步骤 1 仍显示导入件", "cube-10mm" in rail(page),
                  rail(page).replace("\n", " ")[:160])

            # ④ 建模步：导入件只读，不自动渲染
            mark("to-model")
            page.locator("aside ol a[href='/dev/model']").click()
            page.wait_for_selector("text=当前零件来自导入", timeout=60_000)
            page.wait_for_timeout(1200)
            check("P11 建模页不偷偷渲染导入件", "TRI" not in footer(page), footer(page))
            check("P12 步骤 2 标明导入件只读", "导入件 · 只读几何" in rail(page),
                  rail(page).replace("\n", " ")[:160])

            # ⑤ 新建项目：空状态，上一件还在最近列表里
            mark("new-project")
            page.locator("header.h-14 button[title^='项目']").click()
            page.locator("button", has_text="新建项目").first.click()
            page.wait_for_selector("text=把一个零件带进项目", timeout=60_000)
            page.wait_for_function(
                "() => document.querySelector('header.h-14')?.innerText.includes('未命名项目')",
                timeout=60_000,
            )
            check("P13 新建项目回到空项目", "未命名项目" in chip(page), chip(page))
            check("P14 新项目步骤 1 回到选文件或用示例", "选文件或用示例" in rail(page),
                  rail(page).replace("\n", " ")[:140])

            page.locator("aside ol a[href='/dev/model']").click()
            page.wait_for_selector("text=这个项目还没有零件", timeout=60_000)
            check("P15 空项目的建模页给两条真实入口",
                  page.locator("text=去导入").count() >= 1
                  and page.locator("text=用示例开始").count() >= 1)

            # ⑤b 第 1 步的「没有模型？用示例走一遍」：跨页自动渲染，结束时摘掉参数
            mark("example")
            page.locator("aside ol a[href='/dev/preview']").click()
            page.wait_for_selector("text=没有模型？用示例走一遍", timeout=60_000)
            page.get_by_role("link", name="没有模型？用示例走一遍").click()
            page.wait_for_function(
                "() => /MESH\\s+\\d+ TRI/.test(document.body.innerText)",
                timeout=240_000,
            )
            check("P15b 示例入口自动渲染出零件", "phone-holder" in rail(page),
                  rail(page).replace("\n", " ")[:160])
            check("P15c 示例入口摘掉 example 参数", "example=1" not in page.url, page.url)
            check("P15d 示例进入后提示参数可改",
                  page.locator("text=右侧参数可以直接改").count() >= 1)

            # ⑥ 从最近项目打开：零件回来
            mark("open-recent")
            page.locator("header.h-14 button[title^='项目']").click()
            page.wait_for_selector("li button", timeout=30_000)
            page.locator("li button", has_text="cube-10mm").first.click()
            page.wait_for_selector("text=BOUNDING BOX", timeout=120_000)
            check("P16 最近项目打开后零件恢复", "cube-10mm" in rail(page),
                  rail(page).replace("\n", " ")[:160])

            # ⑦ 改名：刷新后保持
            mark("rename")
            page.locator("header.h-14 button[title^='项目']").click()
            field = page.locator("input[aria-label='项目名称']")
            field.fill("我的支架")
            field.press("Enter")
            page.wait_for_function(
                "() => document.querySelector('header.h-14')?.innerText.includes('我的支架')",
                timeout=30_000,
            )
            wait_saved(page)
            mark("reload-2")
            page.reload(wait_until="networkidle", timeout=120_000)
            page.wait_for_selector("text=BOUNDING BOX", timeout=120_000)
            check("P17 改名后刷新仍是新名字", "我的支架" in chip(page), chip(page))

            # ⑧ 复制项目：先保存当前状态，副本独立落盘并成为最近项目
            mark("duplicate-project")
            original_path = next(
                path for path in project_files()
                if path.name != "index.json"
                and json.loads(path.read_text(encoding="utf-8")).get("name") == "我的支架"
            )
            original_record = json.loads(original_path.read_text(encoding="utf-8"))
            before_count = len(project_files())
            page.locator("header.h-14 button[title^='项目']").click()
            page.get_by_role("button", name="复制项目", exact=True).click()
            page.wait_for_function(
                "() => document.querySelector('header.h-14')?.innerText.includes('我的支架 副本')",
                timeout=60_000,
            )
            page.wait_for_selector("text=BOUNDING BOX", timeout=120_000)
            copy_path = next(
                path for path in project_files()
                if path.name != "index.json"
                and json.loads(path.read_text(encoding="utf-8")).get("name") == "我的支架 副本"
            )
            copy_record = json.loads(copy_path.read_text(encoding="utf-8"))
            check("P17b 复制后打开副本且零件仍在",
                  "我的支架 副本" in chip(page) and "cube-10mm" in rail(page),
                  chip(page))
            check("P17c 副本使用新 id 并完整保留项目数据",
                  copy_record["id"] != original_record["id"]
                  and copy_record["data"] == original_record["data"]
                  and len(project_files()) == before_count + 1)
            check("P17d 原项目没有被复制动作改写",
                  json.loads(original_path.read_text(encoding="utf-8")) == original_record)

            # ⑧b 待保存修改落盘失败时不跳转、不假报成功，错误出现在菜单里
            mark("duplicate-project-failure")
            page.route("**/api/projects", lambda route: route.abort())
            page.locator("header.h-14 button[title^='项目']").click()
            field = page.locator("input[aria-label='项目名称']")
            field.fill("未保存副本")
            field.press("Enter")
            page.get_by_role("button", name="复制项目", exact=True).click()
            page.wait_for_selector("p[role='alert']", timeout=30_000)
            check("P17e 复制失败显示原因且不导航",
                  "当前项目保存失败" in page.locator("p[role='alert']").inner_text()
                  and page.url.endswith("/dev/preview")
                  and "未保存副本" in chip(page),
                  page.locator("p[role='alert']").inner_text())
            page.unroute("**/api/projects")
            mark("reload-after-failed-copy")
            page.reload(wait_until="networkidle", timeout=120_000)
            page.wait_for_selector("text=BOUNDING BOX", timeout=120_000)
            check("P17f 刷新后回到已落盘副本",
                  "我的支架 副本" in chip(page) and "未保存副本" not in chip(page),
                  chip(page))

            check("P18 无页面异常", not page_errors, "; ".join(page_errors[:2]))
            page.screenshot(path=str(shot_dir / "project_flow.png"), full_page=True)
            browser.close()
    finally:
        for proc in (web, sidecar):
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()

    print(f"\n{checks} 项断言，{len(problems)} 项失败")
    if problems:
        print("失败：" + "；".join(problems))
    print(f"数据：{data_dir}\n截图：{shot_dir}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
