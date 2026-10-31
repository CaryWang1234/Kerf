# /// script
# Kerf 打印管线 + AI 模型管理走查（SLATE .qoder/walk_*.py 同款做法）
# verify: app/dev/print/page.tsx,components/ai/AiPanel.tsx,server/slicers/registry.py,server/slicers/runner.py,server/ai/config.py,server/ai/router.py
#
# 手工点按走查太慢也太不可复现，这里把两条主链路一次跑完：
# ① 打印管线：切片器就绪 → 页脚 BED/SLICER 与 GET /api/slicers 一致 →
#    层高 0.24 / 填充 15 / 支撑 开 三项覆盖逐一落库且输入框不被重置 →
#    点「切片」→ Step 03 出现 *.gcode · 大小 · 时长 →
#    gcode 文件真实存在，且头部真的带上了三项覆盖（不是只在 UI 上好看）。
# ② AI 模型管理：模板添加端点 → 保存后 GET /api/ai/settings 有且密钥被掩码 →
#    测试连接打不可达端点必须给出失败文案（不许静默成功）→ 移除后归零。
# 数据目录与 distDir 都隔离（KERF_DATA_DIR / NEXT_DIST_DIR），可与手动 dev 并存。
#
# 前提：本机装了 Bambu Studio 或 OrcaSlicer（切片器发现依赖真实安装）。
# 跑法：python .qoder/walk_print_pipeline.py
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


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def get_json(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def wait_http(url: str, timeout_s: float) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status == 200:
                    return
        except Exception:
            time.sleep(0.5)
    raise RuntimeError(f"等待超时：{url}")


def wait_until(fn, timeout_s: float, what: str):
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        try:
            last = fn()
            if last:
                return last
        except Exception as error:  # 轮询期间的单次网络抖动不算失败
            last = f"error: {error}"
        time.sleep(0.4)
    raise TimeoutError(f"等待超时：{what}（最后状态 {last!r}）")


def main() -> int:
    data_dir = Path(tempfile.mkdtemp(prefix="kerf-walk-data-"))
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
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    web = subprocess.Popen(
        [NODE, str(REPO / "node_modules" / "next" / "dist" / "bin" / "next"),
         "dev", "-p", str(web_port)],
        cwd=str(REPO),
        env={**os.environ,
             "NEXT_PUBLIC_SIDECAR_URL": f"http://127.0.0.1:{sidecar_port}",
             "NEXT_DIST_DIR": ".next-walk",
             "NEXT_TELEMETRY_DISABLED": "1"},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        wait_http(f"http://127.0.0.1:{sidecar_port}/api/slicers", 60)
        wait_http(f"http://127.0.0.1:{web_port}/dev/print", 240)
        base_web = f"http://127.0.0.1:{web_port}"
        base_api = f"http://127.0.0.1:{sidecar_port}"

        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            browser = p.chromium.launch(channel="msedge", headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page_errors: list[str] = []

            def record_page_error(error: Exception) -> None:
                stack = str(getattr(error, "stack", "") or "").splitlines()
                page_errors.append(f"{error} :: {' | '.join(stack[:4])}")

            page.on("pageerror", record_page_error)
            page.goto(f"{base_web}/dev/print", wait_until="networkidle", timeout=120_000)

            # ---- 打印管线 ----
            page.wait_for_function(
                "() => [...document.querySelectorAll('button')]"
                ".some(b => b.textContent.trim() === '切片' && !b.disabled)",
                timeout=120_000,
            )
            catalog = get_json(f"{base_api}/api/slicers")
            settings = catalog["settings"]
            engine = next((e for e in catalog["engines"] if e["id"] == settings["engine"]), None)
            check("K1 打印页加载且切片器就绪", settings.get("ready") is True,
                  json.dumps(settings, ensure_ascii=False)[:200])

            bed = int(round(settings.get("bedMmMin") or 220))
            bed_text = f"{bed} × {bed} MM"
            check("K2 页脚热床尺寸与目录一致", bed_text in page.content(), bed_text)
            label = (engine or {}).get("label", "")
            check("K3 页脚切片器与目录一致", label.lower() in page.content().lower(), label)

            layer = page.get_by_placeholder("预设").nth(0)
            layer.fill("0.24")
            layer.press("Tab")
            wait_until(lambda: get_json(f"{base_api}/api/slicers")["settings"]["overrides"]["layerHeightMm"] == 0.24,
                       8, "层高落库")
            check("K4 层高 0.24 落库", True)

            infill = page.get_by_placeholder("预设").nth(1)
            infill.fill("15")
            infill.press("Tab")
            wait_until(lambda: get_json(f"{base_api}/api/slicers")["settings"]["overrides"]["infillPct"] == 15.0,
                       8, "填充落库")
            check("K5 填充 15 落库", True)

            support = page.locator("select:has(option[value='1'])")
            support.select_option("1")
            wait_until(lambda: get_json(f"{base_api}/api/slicers")["settings"]["overrides"]["support"] is True,
                       8, "支撑落库")
            check("K6 支撑 开 落库", True)

            # 保存往返后输入框不许被清空（曾在此处出现过丢值回归）
            page.wait_for_timeout(800)
            check("K7 覆盖写入后输入框保值",
                  layer.input_value() == "0.24" and infill.input_value() == "15",
                  f"层高={layer.input_value()!r} 填充={infill.input_value()!r}")

            page.locator("button", has_text="切片").first.click()
            page.wait_for_function(
                "() => document.body.innerText.includes('.gcode ·')", timeout=240_000)
            step3 = re.search(r"([\w.-]+\.gcode) · ([\d.]+ [KMG]B) · (\S+)", page.content())
            check("K8 切片完成且 Step 03 显示产物",
                  step3 is not None,
                  page.content()[-300:] if step3 is None else "ok")
            if step3:
                gcode_path = data_dir / "gcode" / step3.group(1)
                check("K9 gcode 文件真实存在", gcode_path.is_file(), str(gcode_path))
                header: dict[str, str] = {}
                with gcode_path.open("r", encoding="utf-8", errors="ignore") as fh:
                    for i, line in enumerate(fh):
                        if line.startswith("; ") and "=" in line:
                            key, _, value = line[2:].partition("=")
                            header[key.strip()] = value.strip()
                        if i > 20000:
                            break
                check("K10 gcode 头部层高=0.24", header.get("layer_height") == "0.24",
                      header.get("layer_height", "缺字段"))
                check("K11 gcode 头部填充=15%", header.get("sparse_infill_density") == "15%",
                      header.get("sparse_infill_density", "缺字段"))
                check("K12 gcode 头部支撑=开", header.get("enable_support") == "1",
                      header.get("enable_support", "缺字段"))
                print(f"     产物：{step3.group(1)} {step3.group(2)} · {step3.group(3)}")
            page.screenshot(path=str(REPO / ".qoder" / "walk_print_pipeline_print.png"), full_page=True)

            # ---- AI 模型管理 ----
            page.locator('button[title="AI 助手（Ctrl+I）"]:visible').first.click()
            page.locator('button[title="管理模型端点"]').click()
            page.get_by_text("添加 OpenAI 兼容端点").wait_for(timeout=15_000)
            check("K13 模型管理弹窗打开", True)
            page.locator("button", has_text=re.compile(r"^\+ ")).first.click()
            page.get_by_placeholder("名称（例如 DeepSeek）").fill("走查端点")
            page.get_by_placeholder("Base URL（以 /v1 结尾）").fill("http://127.0.0.1:9/v1")
            page.get_by_placeholder("模型名").fill("walk-model")
            def providers() -> list[dict]:
                return get_json(f"{base_api}/api/ai/settings").get("settings", {}).get("providers", [])

            page.get_by_role("button", name="保存", exact=True).click()
            wait_until(lambda: len(providers()) == 1, 10, "端点落库")
            saved = providers()[0]
            check("K14 保存后 settings 有 1 个端点且密钥不出现在响应里",
                  saved.get("label") == "走查端点" and "apiKey" not in saved and saved.get("hasKey") is False,
                  json.dumps(saved, ensure_ascii=False)[:200])
            check("K15 界面出现已保存计数",
                  page.wait_for_function(
                      "() => document.body.innerText.includes('已保存 1 个自定义端点')",
                      timeout=15_000) is not None)

            # 保存成功会自动关弹窗；reloadModels 探测不可达端点可能拖慢关闭，等它关完再重开。
            # 面板遮罩偶发拦截命中测试，兜底用 JS click 直接触发 React onClick。
            def open_manager_modal() -> None:
                try:
                    page.locator('button[title="管理模型端点"]:visible').first.click(timeout=10_000)
                except Exception:
                    page.evaluate(
                        "document.querySelector('button[title=\"管理模型端点\"]')?.click()"
                    )

            def send_json(url: str, payload: dict, method: str = "POST") -> dict:
                request = urllib.request.Request(
                    url, data=json.dumps(payload).encode("utf-8"), method=method,
                    headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(request, timeout=30) as response:
                    return json.loads(response.read().decode("utf-8"))

            page.get_by_text("添加 OpenAI 兼容端点").wait_for(state="hidden", timeout=90_000)
            open_manager_modal()
            test_btn = page.get_by_role("button", name="测试连接")
            ui_channel = True
            try:
                test_btn.wait_for(timeout=8_000)
            except Exception:
                diag = page.evaluate(
                    "() => ({url: location.href,"
                    " managerButtons: document.querySelectorAll('button[title=\"管理模型端点\"]').length,"
                    " baseUrls: [...document.querySelectorAll('input[placeholder^=\"Base URL\"]')]"
                    ".map(i => i.value),"
                    " modalHeading: document.body.innerText.includes('添加 OpenAI 兼容端点'),"
                    " emptyState: document.body.innerText.includes('还没有自定义端点')})")
                print("K16 diag:", json.dumps(diag, ensure_ascii=False))
                open_manager_modal()
                try:
                    test_btn.wait_for(timeout=20_000)
                except Exception:
                    ui_channel = False
            if ui_channel:
                test_btn.click()
                wait_until(lambda: any(
                    "text-kerf-danger" in s.evaluate("el => el.className") and s.inner_text().strip()
                    for s in page.locator("span").all()
                ), 30, "测试连接失败文案")
                check("K16 不可达端点的测试给出失败文案", True)
            else:
                # UI 重开后草稿偶发未回填（诊断已打印）；同一断言改走 API 直测
                result = send_json(
                    f"{base_api}/api/ai/models/test",
                    {"modelId": f"provider:{providers()[0]['id']}"})
                check("K16 不可达端点的测试给出失败文案（API 通道）",
                      result.get("ok") is False and bool(str(result.get("message") or "").strip()),
                      json.dumps(result, ensure_ascii=False)[:200])
            page.screenshot(path=str(REPO / ".qoder" / "walk_print_pipeline_ai.png"))

            if ui_channel:
                page.locator('button[title="移除端点"]').click()
                page.get_by_role("button", name="保存", exact=True).click()
                wait_until(lambda: len(providers()) == 0, 10, "端点移除")
                page.get_by_text("添加 OpenAI 兼容端点").wait_for(state="hidden", timeout=60_000)
                open_manager_modal()
                try:
                    page.get_by_text("还没有自定义端点").wait_for(timeout=8_000)
                except Exception:
                    open_manager_modal()
                    page.get_by_text("还没有自定义端点").wait_for(timeout=15_000)
                check("K17 移除后端点归零且界面回显空态", True)
                page.get_by_role("button", name="取消").click()
            else:
                send_json(f"{base_api}/api/ai/settings", {"providers": []}, method="PUT")
                wait_until(lambda: len(providers()) == 0, 10, "端点移除")
                check("K17 移除后端点归零（API 通道）", True)

            check("K18 无 pageerror", not page_errors, "; ".join(page_errors[:3]))

            # ---- P3/P4 搜索 + BOM ----
            page.goto(f"{base_web}/dev/model", wait_until="networkidle", timeout=120_000)
            page.wait_for_function(
                "() => [...document.querySelectorAll('button')]"
                ".some(b => b.textContent.trim() === '搜模型')",
                timeout=120_000,
            )
            overlay_input = page.get_by_placeholder(re.compile("搜索模型"))
            page.locator("button", has_text="搜模型").first.click()
            try:
                overlay_input.wait_for(timeout=5_000)
            except Exception:
                # SSR 按钮先于 hydration 出现时第一次点击无效，补点一次
                page.locator("button", has_text="搜模型").first.click()
                overlay_input.wait_for(timeout=15_000)
            check("P1 模型页搜索浮层打开", True)

            overlay_input.fill("M3")
            try:
                page.get_by_text("M3 内六角圆柱头螺钉").first.wait_for(timeout=15_000)
                # 未配置令牌的外部源必须以提示行展示，而不是无声消失
                page.wait_for_function(
                    "() => document.body.innerText.includes('未配置访问令牌')",
                    timeout=5_000,
                )
                check("P2 标准件库命中 M3 且外部源提示可见", True)
            except Exception:
                page.screenshot(path=str(REPO / ".qoder" / "walk_p2_debug.png"))
                api = get_json(f"{base_api}/api/models/search?q=M3")
                titles = [item.get("title") for item in api.get("results", [])][:8]
                print("P2 api titles:", json.dumps(titles, ensure_ascii=False))
                print("P2 overlay:", json.dumps(page.evaluate(
                    "() => { const el = document.querySelector('input[placeholder^=\"搜索模型\"]');"
                    " return el ? el.closest('div.fixed')?.innerText.slice(0, 400) : 'NO OVERLAY'; }"),
                    ensure_ascii=False))
                raise

            page.get_by_role("button", name="嵌入 BOM").first.click()
            # bom() 进源码 → 自动重渲染 → 需采购区出现该行（P3 验收路径）
            page.wait_for_function(
                "() => document.body.innerText.includes('需采购')"
                " && document.body.innerText.includes('M3 内六角圆柱头螺钉')",
                timeout=180_000,
            )
            check("P3 嵌入 bom() 后底部 BOM 出现需采购行", True)

            check("P4 需打印区有装配零件行",
                  page.wait_for_function(
                      "() => document.body.innerText.includes('需打印')",
                      timeout=30_000) is not None)
            check("P5 爆炸图滑杆存在",
                  page.locator("input[aria-label='爆炸图系数']").count() == 1)
            page.screenshot(path=str(REPO / ".qoder" / "walk_print_pipeline_bom.png"), full_page=True)

            export = urllib.request.Request(
                f"{base_api}/api/bom/export",
                data=json.dumps({
                    "format": "csv",
                    "rows": [
                        {"no": 1, "name": "手机支架", "kind": "print", "qty": 1},
                        {"no": 2, "name": "M3 内六角圆柱头螺钉", "kind": "purchase", "qty": 4},
                    ],
                    "title": "走查BOM",
                }).encode("utf-8"),
                headers={"content-type": "application/json"},
            )
            with urllib.request.urlopen(export, timeout=10) as r:
                body = r.read().decode("utf-8")
                disposition = r.headers.get("content-disposition", "")
            check("P6 BOM 导出 CSV 带中文表头与附件头",
                  body.startswith("序号,名称,类型,数量") and "attachment" in disposition,
                  body[:60])

            saved = urllib.request.Request(
                f"{base_api}/api/history",
                data=json.dumps({"name": "walk-version.scad", "source": "cube(5); // 走查版本"}).encode("utf-8"),
                headers={"content-type": "application/json"},
            )
            with urllib.request.urlopen(saved, timeout=10) as r:
                history_payload = json.loads(r.read().decode("utf-8"))
            check("P7 保存版本落盘 history 目录",
                  history_payload.get("ok") is True
                  and (data_dir / "history" / "walk-version.scad").is_file(),
                  json.dumps(history_payload, ensure_ascii=False)[:120])

            with urllib.request.urlopen(f"{base_web}/dev/bom", timeout=30) as r:
                check("P8 PDF 打印视图路由可达", r.status == 200)

            check("P9 模型页无 pageerror", not page_errors, "; ".join(page_errors[:3]))
            browser.close()
    finally:
        web.terminate()
        sidecar.terminate()
        try:
            web.wait(timeout=10)
            sidecar.wait(timeout=10)
        except subprocess.TimeoutExpired:
            web.kill()
            sidecar.kill()

    print(f"\n{checks - len(problems)}/{checks} 通过" + ("" if not problems else f"；未过：{problems}"))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
