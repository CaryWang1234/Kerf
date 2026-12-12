# /// script
# Kerf 跨页零件状态 + 缩放工具走查
# verify: app/dev/preview/page.tsx,app/dev/model/page.tsx,components/parts/PartTools.tsx,
#         components/shell/DevShell.tsx,components/viewport/AssemblyViewer.tsx,
#         lib/importers/common.ts,lib/importers/index.ts,lib/importers/stl.ts
#
# 这轮修的两个病都是"看起来正常、切个页面就露馅"，只有真浏览器能证：
# ① 导入件缩放后，页面上的 BBOX 文案与体积必须按系数/立方变化（不是只有 store 变了）；
# ② 从导入切到建模，当前零件不能被示例模型冲掉——用示例参数滑块的出现证明
#    initialize() 确实跑了、origin 仍是"导入"证明它没顺手渲染覆盖；MESH 为 — 说明没渲染；
# ③ 切回导入页零件还在（旧行为是本地 state 随卸载清空，页面显示成空的）；
# ④ C1 垫底：沉到床下的件在「导入时垫底」关掉时保留负 Z，用零件工具补垫后落到 0；
#    已经在床面的件不能谎报「垫底 +0」（处理记录不该出现）；
# ⑤ C2 减面：越过 50 万阈值时界面必须写出「自动减面 520,200 → … 面」，
#    关掉开关后原始面数原样保留且不留记录——之前只有 console.warn，界面上看不出来。
# ⑥ 全程走客户端路由（点左栏），因为 store 是模块级单例，硬刷新本来就会清空——
#    用 page.goto 测这条会测到一个假失败。
# ⑦ 导入后自动聚焦小零件；热床/聚焦/顶视/缩放必须真实改变 WebGL 画面，
#    不能只把按钮的 active 样式做出来。截图只取 canvas，排除覆盖层变化；
#    用像素均值差而不是 PNG 字节，避免同一画面因编码差异造成假绿。
#
# 跑法：python .qoder/walk_part_tools.py
# ///
from __future__ import annotations

import os
import re
import shutil
import socket
import struct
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

BBOX_RE = re.compile(r"(\d+\.\d) × (\d+\.\d) × (\d+\.\d) mm")
BOTTOM_RE = re.compile(r"BOTTOM\s*(-?[\d.]+)\s*MM")
TRI_RE = re.compile(r"(\d[\d,]*)\s*TRI")

# 10mm 立方体的 12 个三角形（单位顶点，外法线朝外），体积 1000 mm³
CUBE_TRIANGLES = [
    ((0, 0, 0), (1, 1, 0), (1, 0, 0)), ((0, 0, 0), (0, 1, 0), (1, 1, 0)),
    ((0, 0, 1), (1, 0, 1), (1, 1, 1)), ((0, 0, 1), (1, 1, 1), (0, 1, 1)),
    ((0, 0, 0), (1, 0, 0), (1, 0, 1)), ((0, 0, 0), (1, 0, 1), (0, 0, 1)),
    ((0, 1, 0), (0, 1, 1), (1, 1, 1)), ((0, 1, 0), (1, 1, 1), (1, 1, 0)),
    ((0, 0, 0), (0, 0, 1), (0, 1, 1)), ((0, 0, 0), (0, 1, 1), (0, 1, 0)),
    ((1, 0, 0), (1, 1, 0), (1, 1, 1)), ((1, 0, 0), (1, 1, 1), (1, 0, 1)),
]


def write_stl(path: Path, *, z_offset_mm: float = 0.0, repeats: int = 1, size_mm: float = 10.0) -> int:
    """
    写二进制 STL 并返回三角形数。

    重复同一个立方体可以只加面数、不加包围盒：43,350 份 = 520,200 面，
    刚好越过 SIMPLIFY_THRESHOLD_TRIANGLES(500,000) 而不会撑出 5 米长的网格。
    """
    block = b""
    for triangle in CUBE_TRIANGLES:
        record = struct.pack("<3f", 0.0, 0.0, 0.0)
        for vertex in triangle:
            record += struct.pack(
                "<3f", vertex[0] * size_mm, vertex[1] * size_mm, vertex[2] * size_mm + z_offset_mm
            )
        record += struct.pack("<H", 0)
        block += record
    body = block * repeats
    path.write_bytes(struct.pack("<80sI", b"kerf walk fixture", len(CUBE_TRIANGLES) * repeats) + body)
    return len(CUBE_TRIANGLES) * repeats


def write_grid_stl(path: Path, segments: int, cell_mm: float = 0.5) -> int:
    """
    写 segments² × 2 面的平面网格（真实相邻三角形）。

    减面路径必须用这种网格：完全重合的副本 meshopt 减不动，那样测的是
    「减不动不许谎报」而不是「减面是否可见」。510 段 → 520,200 面，越过 500,000 阈值。

    DECISION: 预分配 bytearray 后逐面 pack_into。早先写成 `block += record`，
    在循环里拼 bytes 等于每面都把已累计的 26MB 重拷一遍，一条语句吃掉 47 分钟。
    """
    triangle_count = segments * segments * 2
    body = bytearray(triangle_count * 50)
    offset = 0
    for row in range(segments):
        y0 = row * cell_mm
        y1 = y0 + cell_mm
        for col in range(segments):
            x0 = col * cell_mm
            x1 = x0 + cell_mm
            for tri in (((x0, y0), (x0, y1), (x1, y0)), ((x1, y0), (x0, y1), (x1, y1))):
                struct.pack_into(
                    "<3f9fH",
                    body,
                    offset,
                    0.0, 0.0, 1.0,
                    tri[0][0], tri[0][1], 0.0,
                    tri[1][0], tri[1][1], 0.0,
                    tri[2][0], tri[2][1], 0.0,
                    0,
                )
                offset += 50
    path.write_bytes(struct.pack("<80sI", b"kerf walk grid fixture", triangle_count) + bytes(body))
    return triangle_count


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
    data_dir = Path(tempfile.mkdtemp(prefix="kerf-tools-data-"))
    shot_dir = Path(tempfile.mkdtemp(prefix="kerf-tools-shots-"))
    fixture_dir = Path(tempfile.mkdtemp(prefix="kerf-tools-meshes-"))
    sidecar_port, web_port = free_port(), free_port()
    problems: list[str] = []
    checks = 0
    lap = time.time()

    def check(name: str, passed: bool, detail: str = "") -> bool:
        nonlocal checks, lap
        elapsed, lap = time.time() - lap, time.time()
        checks += 1
        print(
            f"{'ok  ' if passed else 'x   '} {elapsed:6.1f}s  {name}"
            + (f" → {detail}" if not passed and detail else "")
        )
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

    def wait_for_file(page, name: str, timeout_ms: int = 120_000) -> None:
        # 视口上一次的 BBOX 还在，直接 wait_for_selector("text=BOUNDING BOX") 会读到旧件。
        # 底部 FILE 状态换成新文件名才是「这次导入落地了」的信号。
        page.wait_for_function(
            "([sel, want]) => (document.querySelector(sel)?.innerText ?? '').includes(want)",
            arg=["footer.h-7", name],
            timeout=timeout_ms,
        )

    def bottom_of(page) -> str:
        match = BOTTOM_RE.search(status_strip(page).inner_text())
        return match.group(1) if match else ""

    def tri_count_of(page) -> int:
        match = TRI_RE.search(status_strip(page).inner_text())
        return int(match.group(1).replace(",", "")) if match else -1

    def processed_of(page) -> str:
        node = page.locator("text=处理记录")
        return node.first.inner_text() if node.count() else ""

    def ensure_parts_open(page, want: bool) -> None:
        # summary 点击是 toggle 不是「打开」：popover 被头部 overflow 容器裁剪，
        # 开着也不挡视口，盲点会把开着点成关着。先读 DOM 状态再决定点不点。
        is_open = page.evaluate("() => document.querySelector('details')?.open ?? false")
        if is_open != want:
            page.locator("details > summary", has_text="零件").click()
        page.wait_for_function(
            "(want) => (document.querySelector('details')?.open ?? false) === want",
            arg=want, timeout=10_000,
        )

    def bbox_of(page) -> tuple[str, ...]:
        node = page.locator("p", has_text=re.compile(r"BOUNDING BOX")).locator(
            "xpath=following-sibling::p[1]")
        match = BBOX_RE.search(node.inner_text())
        return match.groups() if match else ()

    def desktop_header(page):
        # 必须锁定桌面头部：md:hidden 的移动 header（h-12）也在 DOM 里，locator("header").first
        # 只会拿到一个 "KERF"，让断言变成空断言。AI 浮窗展开时也有一个 header.h-14，
        # 走查全程不开它。
        return page.locator("header.h-14")

    def rail_text(page) -> str:
        # 步骤状态在左侧流程栏（项目名 / 步骤 1..3 / 下一步），头部只留标题与项目条
        return page.locator("aside").first.inner_text()

    def status_strip(page):
        # MODEL / MESH 这类状态项渲染在 <footer>（DevShell.tsx:198）而不是头部，
        # 拿去 header 里找永远找不到。
        return page.locator("footer.h-7")

    def wait_for_settle(page, seconds: float = 10.0) -> str:
        # 给「挂载即偷偷渲染」留足时间落地再取证：固定 wait_for_timeout(1500) 会让
        # 这条最危险的回归晚两步才被抓到（OpenSCAD 首轮渲染约 0.5s，但要防冷启动编译）。
        # 返回收尾时的底部状态文本；出现 TRI 就提前退出。
        deadline = time.time() + seconds
        while time.time() < deadline:
            text = status_strip(page).inner_text()
            if "TRI" in text:
                return text
            time.sleep(0.4)
        return status_strip(page).inner_text()

    try:
        wait_http(f"http://127.0.0.1:{sidecar_port}/api/slicers", 60)
        base = f"http://127.0.0.1:{web_port}"
        wait_http(f"{base}/dev/preview", 240)

        from playwright.sync_api import sync_playwright
        from PIL import Image, ImageChops, ImageStat

        with sync_playwright() as p:
            browser = p.chromium.launch(channel="msedge", headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page_errors: list[str] = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            def canvas_changed(before: Path, after: Path) -> bool:
                with Image.open(before) as left, Image.open(after) as right:
                    diff = ImageChops.difference(left.convert("RGB"), right.convert("RGB"))
                    return max(ImageStat.Stat(diff).mean) > 1.0

            page.goto(f"{base}/dev/preview", wait_until="networkidle", timeout=120_000)
            page.set_input_files("input[type=file]", str(SAMPLE))
            page.wait_for_selector("text=BOUNDING BOX", timeout=30_000)
            check("导入 10mm 立方后 BBOX 为 10³", bbox_of(page) == ("10.0", "10.0", "10.0"),
                  str(bbox_of(page)))
            mesh_before = page.locator("text=/\\d+ TRI · [\\d.]+ CM³/").first.inner_text()
            check("缩放前 10mm 立方体积为 1.00 CM³", "1.00 CM³" in mesh_before, mesh_before)
            check("底已在 Z=0 的件不谎报「垫过底」（无处理记录）",
                  page.locator("text=处理记录").count() == 0)
            check("10mm 立方的 BOTTOM 状态为 0.0 MM", bottom_of(page) == "0.0", bottom_of(page))

            # --- 视角：自动聚焦 + 热床/顶视/缩放 ---
            page.wait_for_timeout(700)
            canvas = page.locator("canvas")
            initial_path = shot_dir / "viewport_initial_focus.png"
            canvas.screenshot(path=str(initial_path))
            check("视口提供视角控制", page.get_by_role("group", name="视角控制").is_visible())
            check("导入后自动聚焦当前零件",
                  page.get_by_role("button", name="聚焦零件", exact=True).get_attribute("aria-pressed") == "true")

            bed_path = shot_dir / "viewport_bed.png"
            page.get_by_role("button", name="热床", exact=True).click()
            page.wait_for_timeout(700)
            canvas.screenshot(path=str(bed_path))
            check("热床视角真实改变画面", canvas_changed(initial_path, bed_path))
            check("热床按钮成为当前视角",
                  page.get_by_role("button", name="热床", exact=True).get_attribute("aria-pressed") == "true")

            focus_path = shot_dir / "viewport_focus.png"
            page.get_by_role("button", name="聚焦零件", exact=True).click()
            page.wait_for_timeout(700)
            canvas.screenshot(path=str(focus_path))
            check("聚焦零件真实改变画面", canvas_changed(bed_path, focus_path))

            top_path = shot_dir / "viewport_top.png"
            page.get_by_role("button", name="顶视", exact=True).click()
            page.wait_for_timeout(700)
            canvas.screenshot(path=str(top_path))
            check("顶视真实改变画面", canvas_changed(focus_path, top_path))

            zoom_path = shot_dir / "viewport_zoom.png"
            page.get_by_role("button", name="放大", exact=True).click()
            page.wait_for_timeout(700)
            canvas.screenshot(path=str(zoom_path))
            check("缩放真实改变画面", canvas_changed(top_path, zoom_path))

            keyboard_path = shot_dir / "viewport_keyboard_bed.png"
            page.keyboard.press("b")
            page.wait_for_timeout(700)
            canvas.screenshot(path=str(keyboard_path))
            check("快捷键 B 恢复热床视角", canvas_changed(zoom_path, keyboard_path))

            # --- B：缩放工具 ---
            page.locator("details > summary", has_text="零件").click()
            page.wait_for_selector("input[type=number]", timeout=10_000)
            page.fill("details input[type=number]", "100")
            page.locator("details button", has_text="应用").click()
            page.wait_for_timeout(400)
            check("把最长边设为 100mm 后 BBOX 变 100³",
                  bbox_of(page) == ("100.0", "100.0", "100.0"), str(bbox_of(page)))
            mesh_after = page.locator("text=/\\d+ TRI · [\\d.]+ CM³/").first.inner_text()
            # 10mm 立方 = 1 cm³；×10 后 100mm 立方 = 1000 cm³（线性 ×10，体积 ×1000）
            check("体积按立方跟着变（1.00 → 1000.00 CM³）", "1000.00 CM³" in mesh_after, mesh_after)
            check("面数不因缩放改变",
                  mesh_before.split(" TRI")[0] == mesh_after.split(" TRI")[0],
                  f"{mesh_before} vs {mesh_after}")
            page.screenshot(path=str(shot_dir / "tools_scaled.png"))

            # --- P0：撤销 / 旋转 / 导出 / 修复 ---
            # 应用缩放后工具条自动收起，先重新展开
            page.locator("details > summary", has_text="零件").click()
            page.locator("details button", has_text="撤销").click()
            page.wait_for_timeout(300)
            check("P0 撤销回退缩放（BBOX 回 10³）",
                  bbox_of(page) == ("10.0", "10.0", "10.0"), str(bbox_of(page)))
            page.locator("details button", has_text=re.compile(r"^×10$")).click()
            page.wait_for_timeout(300)
            check("P0 撤销后可再编辑（×10 回 100³）",
                  bbox_of(page) == ("100.0", "100.0", "100.0"), str(bbox_of(page)))
            # 立方对称：旋转/翻面只验证不报错、尺寸不变、路径走得通
            page.locator("details > summary", has_text="零件").click()
            page.locator("details button", has_text="X90").click()
            page.locator("details button", has_text="翻面").click()
            page.wait_for_timeout(300)
            check("P0 旋转/翻面不报错且立方尺寸不变",
                  bbox_of(page) == ("100.0", "100.0", "100.0"), str(bbox_of(page)))
            with page.expect_download(timeout=15_000) as download_info:
                page.locator("details button", has_text="导出 STL").click()
            check("P0 导出 STL 触发 .stl 下载",
                  download_info.value.suggested_filename.endswith(".stl"),
                  download_info.value.suggested_filename)
            page.locator("details button", has_text="修复网格").click()
            page.wait_for_selector("text=修复完成", timeout=30_000)
            check("P0 修复网格给出可见结果", True)

            # --- A：切到建模不得冲掉导入件 ---
            page.locator("aside ol a[href='/dev/model']").click()
            page.wait_for_selector("text=MODEL", timeout=30_000)
            # 新流程不再自动灌示例源码：导入件在建模页是只读几何，编辑器留空
            page.wait_for_selector("text=当前零件来自导入", timeout=30_000)
            # 提示会自动收走，所以在等「偷偷渲染」落地之前先取证
            notice_seen = page.locator("text=当前零件来自导入").count() >= 1
            status = wait_for_settle(page)
            rail = rail_text(page)
            check("建模页没有偷偷渲染（MESH 仍是 —）",
                  "MESH" in status and "TRI" not in status,
                  status.replace("\n", " ")[:120])
            check("当前零件仍是导入件（步骤 1 显示导入文件名）",
                  "cube-10mm" in rail, rail.replace("\n", " ")[:120])
            check("给了「渲染会替换导入件」提示", notice_seen)

            # 重挂建模页走的是同一条项目恢复路径，同样不许改朝换代
            page.locator("aside ol a[href='/dev/print']").click()
            page.wait_for_selector("text=BED", timeout=30_000)
            page.locator("aside ol a[href='/dev/model']").click()
            page.wait_for_selector("text=当前零件来自导入", timeout=30_000)
            status2 = wait_for_settle(page)
            rail2 = rail_text(page)
            check("重挂建模页后当前零件仍是导入件", "cube-10mm" in rail2,
                  rail2.replace("\n", " ")[:120])
            check("重挂后仍未自动渲染", "TRI" not in status2,
                  status2.replace("\n", " ")[:120])

            # --- A：切到打印、再切回导入，零件与尺寸都还在 ---
            page.locator("aside ol a[href='/dev/print']").click()
            page.wait_for_selector("text=BED", timeout=30_000)
            print_rail = rail_text(page)
            check("打印页接住的是同一个导入件", "cube-10mm" in print_rail,
                  print_rail.replace("\n", " ")[:120])

            page.locator("aside ol a[href='/dev/preview']").click()
            page.wait_for_selector("text=BOUNDING BOX", timeout=30_000)
            check("切回导入页零件没变成空（缩放结果仍在）",
                  bbox_of(page) == ("100.0", "100.0", "100.0"), str(bbox_of(page)))
            page.screenshot(path=str(shot_dir / "tools_back_to_import.png"))

            # --- C1：垫底 ---
            # 每一步用不同的文件名：底部 FILE 状态是「这次导入落地了」的唯一信号，
            # 同一个文件导两次的话，第二次会立刻读到上一次的状态（假绿）。
            sunken_keep = fixture_dir / "sunken-keep.stl"
            sunken_seat = fixture_dir / "sunken-seat.stl"
            for name in (sunken_keep, sunken_seat):
                write_stl(name, z_offset_mm=-20)

            page.locator("label:has-text('导入时垫底') input").set_checked(False)
            page.set_input_files("input[type=file]", str(sunken_keep))
            wait_for_file(page, "sunken-keep.stl")
            check("关掉垫底后沉到床下的件保留 -20.0 MM",
                  bottom_of(page) == "-20.0", bottom_of(page))
            check("没动几何就不该有处理记录", page.locator("text=处理记录").count() == 0)

            page.locator("details > summary", has_text="零件").click()
            page.wait_for_selector("input[type=number]", timeout=10_000)
            page.locator("details button", has_text="垫底到 Z=0").click()
            page.wait_for_selector("text=处理记录", timeout=10_000)
            check("零件工具垫底后底部落到 Z=0", bottom_of(page) == "0.0", bottom_of(page))
            check("垫底量在界面上可见（+20.00 mm）",
                  "垫底 +20.00 mm" in processed_of(page), processed_of(page))
            page.screenshot(path=str(shot_dir / "tools_seated.png"))

            # 开关默认开着：同一份几何再导一次应该直接落床，不用手动垫
            page.locator("label:has-text('导入时垫底') input").set_checked(True)
            page.set_input_files("input[type=file]", str(sunken_seat))
            wait_for_file(page, "sunken-seat.stl")
            check("开着垫底时导入即落床", bottom_of(page) == "0.0", bottom_of(page))
            check("自动垫底也留了处理记录",
                  "垫底 +20.00 mm" in processed_of(page), processed_of(page))

            # --- C2：减面可见可关 ---
            big_reduce = fixture_dir / "big-reduce.stl"
            big_keep = fixture_dir / "big-keep.stl"
            big_triangles = write_grid_stl(big_reduce, 510)  # 520,200 面 > 500,000
            shutil.copyfile(big_reduce, big_keep)
            check("大网格 fixture 确实越过阈值", big_triangles > 500_000, str(big_triangles))

            page.locator("label:has-text('自动减面') input").set_checked(True)
            page.set_input_files("input[type=file]", str(big_reduce))
            # 26MB / 1.56M 顶点的焊接 + 减面，留足时间
            wait_for_file(page, "big-reduce.stl", 300_000)
            notice = processed_of(page)
            reduced = tri_count_of(page)
            match = re.search(r"自动减面 ([\d,]+) → ([\d,]+) 面", notice)
            check(f"界面写明自动减面 {big_triangles:,} → 更少",
                  match is not None and int(match.group(1).replace(",", "")) == big_triangles,
                  notice)
            check("处理记录里的余下面数与底部 MESH 是同一个数",
                  match is not None and int(match.group(2).replace(",", "")) == reduced,
                  f"{notice} / {reduced}")
            check("实际留下的面数确实变少", 0 < reduced < big_triangles, str(reduced))

            page.locator("label:has-text('自动减面') input").set_checked(False)
            page.set_input_files("input[type=file]", str(big_keep))
            wait_for_file(page, "big-keep.stl", 300_000)
            check("关掉开关后原始面数原样保留",
                  tri_count_of(page) == big_triangles, str(tri_count_of(page)))
            check("关掉开关后不再出现减面记录",
                  "自动减面" not in processed_of(page), processed_of(page))
            # 这里不截图：52 万面留在视口里时 swiftshader 每帧都在满载，
            # 截图会把整轮走查拖成十分钟以上。

            # --- P1：单位 sanity + 装配删件 ---
            tiny = fixture_dir / "tiny-inch.stl"
            write_stl(tiny, size_mm=0.5)
            page.set_input_files("input[type=file]", str(tiny))
            wait_for_file(page, "tiny-inch.stl")
            page.wait_for_selector("text=尺寸检查", timeout=10_000)
            check("P1 过小尺寸给出英寸/米换算建议",
                  page.locator("text=×25.4（英寸）").count() >= 1)
            page.locator("button", has_text="×25.4（英寸）").click()
            page.wait_for_timeout(400)
            check("P1 一键按英寸换算（0.5 → 12.7 mm）",
                  bbox_of(page) == ("12.7", "12.7", "12.7"), str(bbox_of(page)))
            ensure_parts_open(page, True)
            check("P1 只剩一个零件时移除按钮禁用",
                  page.locator("details button", has_text="移除零件").is_disabled())

            # --- 摆放：数值 / 对齐 / 拖拽 / 撤销 / 自动排布 ---
            ensure_parts_open(page, False)

            def placement_value(label: str) -> float:
                return float(page.locator("label", has_text=label).locator("input").input_value())

            page.wait_for_selector("text=摆放", timeout=10_000)
            check("摆放卡片随装配出现", page.locator("text=在视口里直接拖动零件").count() == 1)
            page.locator("button", has_text="居中热床").click()
            page.wait_for_timeout(300)
            check("居中热床后 X/Y 中心都是 110",
                  abs(placement_value("X 中心") - 110) < 0.15
                  and abs(placement_value("Y 中心") - 110) < 0.15,
                  f'{placement_value("X 中心")}, {placement_value("Y 中心")}')
            check("居中只动 XY，不动 Z", bottom_of(page) == "0.0", bottom_of(page))

            x_input = page.locator("label", has_text="X 中心").locator("input")
            x_input.fill("50")
            x_input.press("Enter")
            page.wait_for_timeout(300)
            check("填 X=50 生效并留下移动记录",
                  abs(placement_value("X 中心") - 50) < 0.15 and "移动" in processed_of(page),
                  f'{placement_value("X 中心")} / {processed_of(page)}')
            page.locator("button", has_text="贴左").click()
            page.wait_for_timeout(300)
            check("贴左后 X 中心等于半宽（6.35）",
                  abs(placement_value("X 中心") - 6.35) < 0.15, str(placement_value("X 中心")))

            # 拖拽需要一个在屏幕上够大的目标：先 ×10 再居中
            ensure_parts_open(page, True)
            page.locator("details button", has_text=re.compile(r"^×10$")).click()
            page.wait_for_timeout(300)
            page.locator("button", has_text="居中热床").click()
            page.wait_for_timeout(300)
            # 床面拖拽要走整床视角：自动聚焦跟随零件尺寸，但不会跟随每次平移，
            # 否则用户拖一下就被相机拉回去。这里先显式恢复热床再取画布中心。
            page.get_by_role("button", name="热床", exact=True).click()
            page.wait_for_timeout(500)
            canvas = page.locator("canvas").bounding_box()
            cx, cy = canvas["x"] + canvas["width"] / 2, canvas["y"] + canvas["height"] / 2
            page.mouse.move(cx, cy)
            page.mouse.down()
            page.mouse.move(cx + 80, cy + 30, steps=12)
            page.mouse.up()
            page.wait_for_timeout(400)
            dragged_x = placement_value("X 中心")
            check("视口拖拽把零件沿床面挪动（X 中心变大）", dragged_x > 111, str(dragged_x))
            check("拖拽烘进顶点并留下移动记录", "移动" in processed_of(page), processed_of(page))
            check("拖拽只动 XY，底部仍贴床", bottom_of(page) == "0.0", bottom_of(page))
            page.screenshot(path=str(shot_dir / "tools_dragged.png"))

            ensure_parts_open(page, True)
            page.locator("details button", has_text="撤销").click()
            page.wait_for_timeout(300)
            check("撤销回退拖拽（X 中心回 110）",
                  abs(placement_value("X 中心") - 110) < 0.15, str(placement_value("X 中心")))
            page.locator("button", has_text="自动排布").click()
            page.wait_for_timeout(300)
            check("自动排布把件放到 (5,5) 留白位（127 宽 → 中心 68.5）",
                  abs(placement_value("X 中心") - 68.5) < 0.15
                  and abs(placement_value("Y 中心") - 68.5) < 0.15,
                  f'{placement_value("X 中心")}, {placement_value("Y 中心")}')

            check("全程无页面异常", not page_errors, "; ".join(page_errors[:2]))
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
    print(f"截图：{shot_dir}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
