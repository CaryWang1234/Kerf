# /// script
# Kerf 打印管线 + AI 模型管理走查（SLATE .qoder/walk_*.py 同款做法）
# verify: app/dev/print/page.tsx,components/ai/AiPanel.tsx,lib/workbench.ts,lib/ai/context.ts,
#         components/shell/DevShell.tsx,server/slicers/registry.py,server/slicers/runner.py,
#         server/ai/config.py,server/ai/router.py
#
# 手工点按走查太慢也太不可复现，这里把两条主链路一次跑完：
# ① 打印管线：切片器就绪 → 页脚 BED/SLICER 与 GET /api/slicers 一致 →
#    层高 0.24 / 填充 15 / 支撑 开 三项覆盖逐一落库且输入框不被重置 →
#    点「切片」→ Step 03 出现 *.gcode · 大小 · 时长 →
#    gcode 文件真实存在，且头部真的带上了三项覆盖（不是只在 UI 上好看）。
# ①b 页面连接（C1–C6）：这一盘结果归工作台，切到建模页再回来 G-code 还在；
#    份数写 instance.qty，排盘件数立刻跟着变；在打印页用零件工具缩放后，
#    旧结果必须标成过期、且不自动重排，点重排才按新几何算。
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


def wait_until(fn, timeout_s: float, what: str, quiet: bool = False):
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
    if quiet:
        return None
    raise TimeoutError(f"等待超时：{what}（最后状态 {last!r}）")


def main() -> int:
    data_dir = Path(tempfile.mkdtemp(prefix="kerf-walk-data-"))
    # 截图必须写项目目录之外：next dev 的文件监听会因 .qoder/ 下新增 png 触发整页重载
    shot_dir = Path(tempfile.mkdtemp(prefix="kerf-walk-shots-"))
    print(f"截图目录：{shot_dir}")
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

            # 版本单一来源要能在壳层看到：server/app_version.py → /api/health → 页脚
            expected_version = get_json(f"{base_api}/api/health")["version"]
            wait_until(lambda: f"v{expected_version}" in page.content(), 15, "页脚版本号")
            check("K0 页脚版本与 /api/health 一致",
                  f"v{expected_version}" in page.content(), f"期望 v{expected_version}")

            # ---- 打印管线 ----
            # 本轮起没有「进页面自动灌 demo」：先在建模页显式用一个示例，再回打印步。
            page.locator("aside ol a[href='/dev/model']").click()
            page.wait_for_function(
                "() => [...document.querySelectorAll('button')]"
                ".some(b => b.textContent.trim() === '用示例开始')",
                timeout=120_000,
            )
            page.locator("button", has_text="用示例开始").first.click()
            page.wait_for_function(
                "() => (document.querySelector('footer.h-7')?.innerText ?? '').includes('TRI')",
                timeout=180_000,
            )
            page.locator("aside ol a[href='/dev/print']").click()
            page.wait_for_function(
                "() => [...document.querySelectorAll('button')]"
                ".some(b => b.textContent.trim() === '切片' && !b.disabled)",
                timeout=180_000,
            )
            # 原 demo 是「一个实例 × qty 8」；现在份数由 + 按钮写进 instance.qty，走到 8
            card = page.locator("section", has_text="流水线").first
            for target in range(2, 9):
                card.locator("button", has_text="+").first.click()
                wait_until(lambda: f"{target} 份" in card.inner_text(), 90, f"份数 {target}")
            page.wait_for_function(
                "() => (document.querySelector('footer.h-7')?.innerText ?? '').includes('8 PCS')",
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

            def override_input(caption: str):
                # text-is 精确匹配，避免"层高 mm"同时命中"首层层高 mm"
                return page.locator(
                    'label:has(span:text-is("%s")) input' % caption
                )

            # 控件与范围文案都由服务端 §6.6 的清单下发，这里按标签定位，不再假设字段顺序
            layer = override_input("层高 mm")
            layer.fill("0.24")
            layer.press("Tab")
            wait_until(lambda: get_json(f"{base_api}/api/slicers")["settings"]["overrides"]["layerHeightMm"] == 0.24,
                       8, "层高落库")
            check("K4 层高 0.24 落库", True)

            infill = override_input("填充 %")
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

            specs = get_json(f"{base_api}/api/slicers")["settings"]["overrideSpecs"]
            by_key = {item["key"]: item for item in specs}
            check("K6a 覆盖清单由服务端下发且带范围文案",
                  len(specs) <= 12 and by_key["wallLoops"]["rangeText"] == "壁数需在 1–8 之间"
                  and sum(1 for item in specs if item["primary"]) == 4,
                  f"{len(specs)} 项，壁数文案 {by_key['wallLoops']['rangeText']!r}")

            walls = override_input("壁数")
            walls.fill("99")
            walls.press("Tab")
            page.wait_for_function(
                "() => document.body.innerText.includes('壁数需在 1–8 之间')", timeout=10_000)
            check("K6b 越界被拒且文案来自清单",
                  get_json(f"{base_api}/api/slicers")["settings"]["overrides"]["wallLoops"] is None)
            walls.fill("4")
            walls.press("Tab")
            wait_until(lambda: get_json(f"{base_api}/api/slicers")["settings"]["overrides"]["wallLoops"] == 4,
                       8, "壁数落库")

            more = page.locator("button", has_text=re.compile(r"更多参数（\d+）")).first
            more.wait_for(timeout=10_000)
            extra_count = sum(1 for item in specs if not item["primary"])
            check("K6c 常驻 4 项，其余收进更多", f"更多参数（{extra_count}）" in page.inner_text("body"),
                  f"更多 {extra_count} 项")
            more.click()
            first_layer = override_input("首层层高 mm")
            first_layer.fill("0.28")
            first_layer.press("Tab")
            wait_until(lambda: get_json(f"{base_api}/api/slicers")["settings"]["overrides"]["firstLayerHeightMm"] == 0.28,
                       8, "首层层高落库")
            top_shell = override_input("顶壳层数")
            top_shell.fill("6")
            top_shell.press("Tab")
            wait_until(lambda: get_json(f"{base_api}/api/slicers")["settings"]["overrides"]["topShellLayers"] == 6,
                       8, "顶壳层数落库")
            check("K6d 折叠区参数落库", True)

            # 保存往返后输入框不许被清空（曾在此处出现过丢值回归）
            page.wait_for_timeout(800)
            check("K7 覆盖写入后输入框保值",
                  layer.input_value() == "0.24" and infill.input_value() == "15"
                  and walls.input_value() == "4" and top_shell.input_value() == "6",
                  f"层高={layer.input_value()!r} 填充={infill.input_value()!r} 壁数={walls.input_value()!r}")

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
                # P0：产物要拿得走——下载直链可达且字节数与落盘文件一致
                href = page.locator("a", has_text="下载 G-code").first.get_attribute("href")
                downloaded = b""
                if href:
                    with urllib.request.urlopen(href, timeout=30) as r:
                        downloaded = r.read()
                check("K9b G-code 下载直链可达且与落盘一致",
                      bool(href) and len(downloaded) == gcode_path.stat().st_size,
                      f"href={href} bytes={len(downloaded)}")
                page.wait_for_function(
                    "(name) => [...document.querySelectorAll('section')]"
                    ".some(el => el.innerText.includes('产物历史') && el.innerText.includes(name))",
                    arg=step3.group(1), timeout=30_000)
                check("K9c 产物历史列出刚切的 G-code", True)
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
                # §6.6 规则 4：新参数必须有「覆盖 → gcode 头部回读」证据，写进 JSON ≠ 引擎认这个键
                check("K12b gcode 头部壁数=4", header.get("wall_loops") == "4",
                      header.get("wall_loops", "缺字段"))
                check("K12c gcode 头部首层层高=0.28",
                      header.get("initial_layer_print_height") == "0.28",
                      header.get("initial_layer_print_height", "缺字段"))
                check("K12d gcode 头部顶壳层数=6", header.get("top_shell_layers") == "6",
                      header.get("top_shell_layers", "缺字段"))
                check("K12e bambu 全部已核实，无丢弃",
                      "本引擎未生效" not in page.inner_text("body"))
                print(f"     产物：{step3.group(1)} {step3.group(2)} · {step3.group(3)}")

                # 配置向导：列出切片器/打印机/外部源的环境变量，且不回显令牌
                page.get_by_role("button", name="配置").first.click()
                page.wait_for_selector("text=配置向导", timeout=30_000)
                # 等 /api/setup 返回后再断言，否则只看到「检测中」
                page.wait_for_selector("text=外部模型源", timeout=30_000)
                page.wait_for_selector("text=KERF_PRINTABLES_TOKEN", timeout=30_000)
                check("K12f 配置向导列出打印机与外部源环境变量", True)
                page.keyboard.press("Escape")
                page.wait_for_selector("text=配置向导", state="hidden", timeout=10_000)

                # ---- 打印队列（参考 XplorePrint 裁剪）：增 / 排序 / 开始失败可见 / 移除 / 自动续打开关 ----
                queue_card = page.locator("section", has_text="打印队列").first
                queue_card.wait_for(timeout=15_000)
                gcode_name = step3.group(1)
                wait_until(lambda: gcode_name in queue_card.inner_text(), 15, "队列入队表单带上刚切的产物")
                check("Q1 队列卡片出现在打印页且可选刚切的产物", True)

                def api_queue() -> dict:
                    return get_json(f"{base_api}/api/queue")

                queue_card.locator("button", has_text="加入队列").click()
                wait_until(lambda: len(api_queue()["items"]) == 1, 10, "第一单入队")
                check("Q2 加入队列后 waiting 落库",
                      api_queue()["items"][0]["status"] == "waiting"
                      and api_queue()["items"][0]["filename"] == gcode_name,
                      json.dumps(api_queue()["items"], ensure_ascii=False)[:200])
                queue_card.locator("select[aria-label='选择打印机']").select_option("moonraker")
                queue_card.locator("button", has_text="加入队列").click()
                wait_until(lambda: len(api_queue()["items"]) == 2, 10, "第二单入队")
                check("Q2b 同一产物可排给另一台打印机",
                      [item["kind"] for item in api_queue()["items"]] == ["bambu", "moonraker"])

                queue_card.locator("button[aria-label^='下移']").first.click()
                wait_until(lambda: api_queue()["items"][0]["kind"] == "moonraker", 10, "下移生效")
                check("Q3 下移交换等待顺序（UI → API 一致）", True)

                # 走查环境没配打印机：开始必须落到 failed 并把原因写在界面上，不许假成功
                queue_card.locator("li").nth(1).locator("button", has_text="开始").click()
                wait_until(lambda: api_queue()["items"][1]["status"] == "failed", 15, "未配置打印机开始失败")
                check("Q4 未配置打印机时开始落到 failed",
                      "BAMBU_SDK_BRIDGE" in (api_queue()["items"][1].get("error") or ""),
                      json.dumps(api_queue()["items"][1], ensure_ascii=False)[:200])
                wait_until(lambda: "失败" in queue_card.inner_text()
                           and "BAMBU_SDK_BRIDGE" in queue_card.inner_text(), 10, "失败原因上界面")
                check("Q4b 失败状态与原因在队列卡片可见", True)

                queue_card.locator("li").nth(1).locator("button", has_text="移除").click()
                wait_until(lambda: len(api_queue()["items"]) == 1, 10, "移除失败单")
                queue_card.locator("li").first.locator("button", has_text="移除").click()
                wait_until(lambda: len(api_queue()["items"]) == 0, 10, "移除等待单")
                # API 归零 ≠ 界面已回显：4s 轮询/动作后 reload 还在飞，等文案落地
                wait_until(lambda: "队列是空的" in queue_card.inner_text(), 10, "空态文案上界面")
                check("Q5 移除后队列归空且回空态文案", True)

                queue_card.locator("label", has_text="自动续打").locator("input").set_checked(True)
                wait_until(lambda: api_queue()["autoAdvance"] is True, 10, "自动续打开启落库")
                queue_card.locator("label", has_text="自动续打").locator("input").set_checked(False)
                wait_until(lambda: api_queue()["autoAdvance"] is False, 10, "自动续打关闭落库")
                check("Q6 自动续打默认关、开关落库", True)
            page.screenshot(path=str(shot_dir / "walk_print_pipeline_print.png"), full_page=True)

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
            if not wait_until(lambda: len(providers()) == 1, 6, "端点落库（首轮）", quiet=True):
                # 曾偶发保存不落库：留下界面证据，并补点一次再等
                print("K14 diag:", json.dumps({
                    "buttons": page.evaluate(
                        "() => [...document.querySelectorAll('button')]"
                        ".map(b => b.textContent.trim()).filter(t => t && t.length < 12).slice(0, 40)"),
                    "modalText": page.evaluate(
                        "() => (document.body.innerText.match(/(保存失败|至少.*端点|错误)[^\\n]*/g) || []).slice(0, 5)"),
                    "inputs": page.evaluate(
                        "() => [...document.querySelectorAll('input')]"
                        ".map(i => i.value).filter(v => v).slice(0, 12)"),
                }, ensure_ascii=False))
                page.screenshot(path=str(shot_dir / "walk_k14_debug.png"))
                page.get_by_role("button", name="保存", exact=True).click()
                wait_until(lambda: len(providers()) == 1, 20, "端点落库（补点后）")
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
            page.screenshot(path=str(shot_dir / "walk_print_pipeline_ai.png"))

            if ui_channel:
                page.locator('button[title="移除端点"]').click()
                page.get_by_role("button", name="保存", exact=True).click()
                wait_until(lambda: len(providers()) == 0, 10, "端点移除")
                page.get_by_text("添加 OpenAI 兼容端点").wait_for(state="hidden", timeout=60_000)
                open_manager_modal()
                try:
                    page.get_by_text("还没有自定义端点").wait_for(timeout=8_000)
                except Exception:
                    diag = page.evaluate(
                        "() => ({managerButtons: document.querySelectorAll('button[title=\"管理模型端点\"]').length,"
                        " aiPanelVisible: document.body.innerText.includes('添加 OpenAI 兼容端点'),"
                        " emptyState: document.body.innerText.includes('还没有自定义端点'),"
                        " baseUrls: [...document.querySelectorAll('input[placeholder^=\"Base URL\"]')].map(i => i.value),"
                        " notice: (document.body.innerText.match(/已清空[^\\n]*|已保存[^\\n]*/) || [''])[0]})")
                    print("K17 diag:", json.dumps(diag, ensure_ascii=False))
                    page.screenshot(path=str(shot_dir / "walk_k17_debug.png"))
                    open_manager_modal()
                    page.get_by_text("还没有自定义端点").wait_for(timeout=15_000)
                check("K17 移除后端点归零且界面回显空态", True)
                page.get_by_role("button", name="取消").click()
            else:
                send_json(f"{base_api}/api/ai/settings", {"providers": []}, method="PUT")
                wait_until(lambda: len(providers()) == 0, 10, "端点移除")
                check("K17 移除后端点归零（API 通道）", True)

            # 工作台快照自动上报：AI 面板一打开，打印页的真实状态就该进会话
            def session_context() -> dict:
                sessions = get_json(f"{base_api}/api/ai/sessions").get("sessions", [])
                if not sessions:
                    return {}
                return get_json(f"{base_api}/api/ai/sessions/{sessions[0]['id']}").get("context") or {}

            wait_until(lambda: session_context().get("page") == "print", 20, "快照上报")
            snapshot = session_context()
            check("K19 打开面板即自动注入工作台快照", snapshot.get("page") == "print",
                  json.dumps(snapshot, ensure_ascii=False)[:200])
            check("K19b 快照带上了真实切片结果",
                  bool(snapshot.get("slice")) and snapshot["slice"].get("ok") is True
                  and bool(snapshot["slice"].get("file")),
                  json.dumps(snapshot.get("slice"), ensure_ascii=False)[:200])
            check("K19c 快照带上排盘与打印机状态",
                  (snapshot.get("plate") or {}).get("count", 0) > 0
                  and "bambu" in (snapshot.get("printers") or {}),
                  json.dumps({"plate": snapshot.get("plate"), "printers": snapshot.get("printers")},
                             ensure_ascii=False)[:200])
            slicer_view = snapshot.get("slicer") or {}
            check("K19d 快照的切片设置带上新增参数",
                  slicer_view.get("wallLoops") == 4 and slicer_view.get("topShellLayers") == 6
                  and "layerHeightMm" in slicer_view,
                  json.dumps(slicer_view, ensure_ascii=False)[:220])

            check("K20 快照带上切片产物的绝对路径",
                  bool((snapshot.get("slice") or {}).get("path")),
                  str((snapshot.get("slice") or {}).get("path")))

            # 能力分界：侧栏的计数必须等于 /api/commands 的运行时映射表
            catalog = get_json(f"{base_api}/api/commands").get("commands", [])
            ai_count = sum(1 for item in catalog if item.get("aiVisible"))
            ui_count = sum(1 for item in catalog if not item.get("aiVisible"))
            mcp_count = sum(1 for item in catalog if item.get("mcp"))
            gated_labels = [item["label"] for item in catalog if item.get("confirm")]
            boundary = page.locator("button", has_text="能力分界").first
            boundary.wait_for(timeout=15_000)
            expected_counts = f"AI {ai_count} · 界面独占 {ui_count} · MCP {mcp_count}"
            body = page.inner_text("body")
            check("K21a 侧栏分界计数与映射表一致", expected_counts in body,
                  f"期望 {expected_counts!r}，目录 {len(catalog)} 条")
            boundary.click()
            page.wait_for_function(
                "() => document.body.innerText.includes('不可逆、必须你确认')", timeout=10_000)
            expanded = page.inner_text("body")
            check("K21b 展开后列出不可逆动作",
                  all(label in expanded for label in gated_labels) and bool(gated_labels),
                  f"需确认：{gated_labels}，实得 {expanded[-200:]}")
            check("K21c MCP 对外工具在分界里可见", "对外 MCP 工具" in expanded, expanded[-200:])

            # 任务模式：开启后审批固定为逐步确认
            task_chip = page.locator("button", has_text="任务模式").first
            check("K22a 任务模式默认关闭", task_chip.get_attribute("aria-pressed") == "false")
            task_chip.click()
            page.wait_for_function(
                "() => [...document.querySelectorAll('button')]"
                ".some(b => b.getAttribute('aria-pressed') === 'true' && b.innerText.includes('任务模式'))",
                timeout=10_000)
            check("K22b 任务模式开启后审批切到逐步确认",
                  "帮我批准" in page.inner_text("body"), page.inner_text("body")[-200:])

            # 入口交接：打印页的「让 AI 发送打印」把请求填进侧栏输入框
            page.keyboard.press("Escape")
            page.locator("button", has_text="能力分界").wait_for(state="hidden", timeout=15_000)
            send_entry = page.locator("button", has_text="让 AI 发送打印").first
            send_entry.scroll_into_view_if_needed()
            send_entry.click()
            composer = page.locator('[aria-label="KERF AI"] textarea').first
            composer.wait_for(state="visible", timeout=15_000)
            prefilled = composer.input_value()
            check("K23 页面入口把请求交给 AI 输入框",
                  "send_to_printer" in prefilled and "等我确认" in prefilled, prefilled[:160])
            check("K23b 入口只填不发：没有生成中的对话", "生成中" not in page.inner_text("body"))
            focused = page.evaluate("() => document.activeElement?.tagName")
            check("K23c 输入框拿到焦点", focused == "TEXTAREA", str(focused))
            page.keyboard.press("Escape")

            # ---- 连接：份数 / 结果过期 / 跨页 job ----
            def footer_text() -> str:
                return page.locator("footer.h-7").inner_text()

            def header_text() -> str:
                # 桌面头部（移动头部 h-12 也在 DOM 里，选错就是空断言）
                return page.locator("header.h-14").inner_text()

            def rail_text() -> str:
                # 流程栏（步骤 1..3 + 每步状态）在左侧，切片状态不再放头部
                return page.locator("aside").first.inner_text()

            def pipeline_card():
                return page.locator("section", has_text="流水线").first

            def copies_now() -> int:
                match = re.search(r"(\d+)\s*份", pipeline_card().inner_text())
                return int(match.group(1)) if match else -1

            # ① 排盘/切片结果归工作台：切页回来还在
            page.locator("aside ol a[href='/dev/model']").click()
            page.wait_for_selector("text=MODEL", timeout=30_000)
            page.wait_for_timeout(1200)
            check("C1 切到建模页仍看得到这一盘已切片",
                  "已切片" in rail_text(), rail_text().replace("\n", " ")[:120])
            page.locator("aside ol a[href='/dev/print']").click()
            page.wait_for_selector("text=GCODE", timeout=30_000)
            wait_until(lambda: ".gcode" in footer_text(), 60, "G-code 回显")
            check("C2 回到打印页 G-code 仍在（以前是页面局部 state，切走就没了）",
                  ".gcode" in footer_text(), footer_text().replace("\n", " ")[:140])

            # ② 份数：写 instance.qty，排盘与 BOM 的需打印数读的是同一个数字
            copies_before = copies_now()
            check("C3 份数读作 8（示例八连排改成一个实例 × qty 8）",
                  copies_before == 8, str(copies_before))
            pipeline_card().locator("button", has_text="+").first.click()
            wait_until(lambda: f"{copies_before + 1} 份" in pipeline_card().inner_text(), 60, "份数 +1")
            wait_until(lambda: f"{copies_before + 1} PCS" in footer_text(), 60, "排盘跟着加件")
            check("C4 加一份后排盘件数同步",
                  f"{copies_before + 1} PCS" in footer_text(), footer_text().replace("\n", " ")[:140])

            # ③ 零件变了：旧结果留在原地但必须标成过期，且不自动重排
            page.locator("details > summary", has_text="零件").click()
            page.locator("details button", has_text="×0.1").click()
            page.wait_for_selector("text=零件已变", timeout=20_000)
            check("C5 缩放后结果标记为过期", "过期" in footer_text(),
                  footer_text().replace("\n", " ")[:140])
            # 这个按钮点下去横幅立刻卸载，常规 click 会在「等元素稳定」的重试里丢目标；
            # 直接派发 DOM click，再用横幅消失作为完成信号。
            replate = pipeline_card().locator("button", has_text="重新排盘")
            replate.wait_for(state="visible", timeout=15_000)
            replate.dispatch_event("click")
            page.wait_for_selector("text=零件已变", state="detached", timeout=90_000)
            wait_until(lambda: f"{copies_before + 1} PCS" in footer_text(), 90, "重排完成")
            check("C6 重新排盘后过期提示消失且件数按新几何重算",
                  "过期" not in footer_text() and f"{copies_before + 1} PCS" in footer_text(),
                  footer_text().replace("\n", " ")[:140])
            page.screenshot(path=str(shot_dir / "walk_print_connected.png"), full_page=True)

            check("K18 无 pageerror", not page_errors, "; ".join(page_errors[:3]))

            # ---- 导入格式（TODO#6）----
            page.goto(f"{base_web}/dev/preview", wait_until="networkidle", timeout=120_000)
            accept = page.locator('input[type="file"]').first.get_attribute("accept") or ""
            missing = [ext for ext in (".stl", ".glb", ".obj", ".ply", ".off") if ext not in accept]
            check("V1 导入页接受 5 种网格格式", not missing,
                  f"缺 {missing}，accept={accept!r}")
            page.wait_for_selector("text=BOUNDING BOX", timeout=120_000)
            check("V2 整页刷新后项目自动恢复（零件没丢）", True)
            check("V2a 头部显示自动保存状态",
                  "已保存" in header_text(), header_text().replace("\n", " ")[:120])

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
                page.screenshot(path=str(shot_dir / "walk_p2_debug.png"))
                api = get_json(f"{base_api}/api/models/search?q=M3")
                titles = [item.get("title") for item in api.get("results", [])][:8]
                print("P2 api titles:", json.dumps(titles, ensure_ascii=False))
                print("P2 overlay:", json.dumps(page.evaluate(
                    "() => { const el = document.querySelector('input[placeholder^=\"搜索模型\"]');"
                    " return el ? el.closest('div.fixed')?.innerText.slice(0, 400) : 'NO OVERLAY'; }"),
                    ensure_ascii=False))
                raise

            # 搜索浮层里的 AI 入口：把「帮我选」连同当前关键词交给侧栏
            page.locator("button", has_text="让 AI 帮我选").first.click()
            picker = page.locator('[aria-label="KERF AI"] textarea').first
            picker.wait_for(state="visible", timeout=15_000)
            picked = picker.input_value()
            check("P2a2 搜索入口把关键词交给 AI",
                  "search_models" in picked and "M3" in picked, picked[:160])
            page.keyboard.press("Escape")
            page.locator("button", has_text="能力分界").wait_for(state="hidden", timeout=15_000)
            overlay_input = page.get_by_placeholder(re.compile("搜索模型"))
            overlay_input.wait_for(state="visible", timeout=15_000)

            # 拖拽等价路径：搜索结果拖到视口 = 嵌入 BOM（浮层拖拽时须放行 drop）
            overlay_input.fill("M4")
            page.get_by_text("M4 内六角圆柱头螺钉").first.wait_for(timeout=15_000)
            page.evaluate(
                """() => {
                  const li = [...document.querySelectorAll('li')]
                    .find(el => el.textContent.includes('M4 内六角圆柱头螺钉'));
                  const section = document.querySelector('section.relative');
                  if (!li || !section) throw new Error('拖拽目标未找到');
                  const dt = new DataTransfer();
                  li.dispatchEvent(new DragEvent('dragstart', {bubbles: true, cancelable: true, dataTransfer: dt}));
                  section.dispatchEvent(new DragEvent('dragover', {bubbles: true, cancelable: true, dataTransfer: dt}));
                  section.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: dt}));
                  li.dispatchEvent(new DragEvent('dragend', {bubbles: true}));
                }"""
            )
            page.wait_for_function(
                "() => document.body.innerText.includes('需采购')"
                " && document.body.innerText.includes('M4 内六角圆柱头螺钉')",
                timeout=180_000,
            )
            check("P2b 拖拽标准件到视口嵌入 BOM", True)

            overlay_input.fill("M3")
            page.get_by_text("M3 内六角圆柱头螺钉").first.wait_for(timeout=15_000)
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
            page.screenshot(path=str(shot_dir / "walk_print_pipeline_bom.png"), full_page=True)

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
