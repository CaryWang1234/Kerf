"""Kerf 桌面入口：内嵌 FastAPI + pywebview。

源码运行：python -m uv run --directory server python desktop.py
打包后：Kerf.exe（PyInstaller one-folder，安装包由 Inno Setup 生成）
--remote：不开窗口，只起服务，便于调试或无头环境。
"""

from __future__ import annotations

import argparse
import ctypes
import os
import socket
import sys
import threading
import time
import urllib.request
from ctypes import wintypes
from pathlib import Path

APP_NAME = "Kerf"
WINDOW_TITLE = "Kerf 工作台"
PREFERRED_PORT = int(os.environ.get("KERF_SIDECAR_PORT", "8765"))
WINDOW_SIZE = (1280, 860)
ERROR_ALREADY_EXISTS = 183

_MUTEX = None
_LOG_STREAM = None


def _base_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def _bundle_root() -> Path:
    return Path(getattr(sys, "_MEIPASS", _base_dir()))


def _icon_path() -> Path | None:
    for root in (_bundle_root(), _base_dir(), _base_dir().parent / "assets"):
        candidate = root / "kerf.ico"
        if candidate.is_file():
            return candidate
    return None


def log(message: str) -> None:
    from config import DATA_DIR

    line = f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {message}\n"
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        with (DATA_DIR / "desktop.log").open("a", encoding="utf-8") as handle:
            handle.write(line)
    except OSError:
        pass
    if sys.stdout is not None and sys.stdout is not _LOG_STREAM:
        try:
            sys.stdout.write(line)
            sys.stdout.flush()
        except (OSError, ValueError):
            pass


def _show_message(title: str, text: str, error: bool = False) -> None:
    if os.name == "nt":
        flags = 0x10 if error else 0x40
        ctypes.windll.user32.MessageBoxW(None, text, f"{APP_NAME} · {title}", flags)
    else:
        print(f"[{title}] {text}", file=sys.stderr)


def _try_acquire_instance() -> bool:
    global _MUTEX
    if os.name != "nt":
        return True
    kernel32 = ctypes.windll.kernel32
    kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    handle = kernel32.CreateMutexW(None, False, "Local\\KerfDesktopInstance")
    if not handle:
        return True
    if kernel32.GetLastError() == ERROR_ALREADY_EXISTS:
        kernel32.CloseHandle(handle)
        return False
    _MUTEX = handle
    return True


def _focus_existing_window() -> bool:
    if os.name != "nt":
        return False
    user32 = ctypes.windll.user32
    user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
    user32.FindWindowW.restype = wintypes.HWND
    handle = user32.FindWindowW(None, WINDOW_TITLE)
    if not handle:
        return False
    user32.ShowWindowAsync(handle, 9)  # SW_RESTORE
    user32.SetForegroundWindow(handle)
    return True


def _notify_already_running() -> None:
    for _ in range(8):
        if _focus_existing_window():
            return
        time.sleep(0.25)
    _show_message("已在运行", "Kerf 已经在运行。")


def _port_in_use(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.3):
            return True
    except OSError:
        return False


def _choose_port(preferred: int) -> int:
    if not _port_in_use(preferred):
        return preferred
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _start_server(port: int, log_stream=None) -> tuple[object, threading.Thread]:
    global _LOG_STREAM
    if log_stream is not None:
        _LOG_STREAM = log_stream
        sys.stdout = log_stream
        sys.stderr = log_stream

    import uvicorn

    from main import app

    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_level="warning",
        access_log=False,
        log_config=None,
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, name="kerf-http", daemon=True)
    thread.start()
    return server, thread


def _wait_ready(base_url: str, timeout: float = 30.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{base_url}/api/health", timeout=1.5) as response:
                if response.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(0.25)
    return False


def _run_window(base_url: str) -> None:
    import webview

    log("creating webview window")
    icon = _icon_path()
    window = webview.create_window(
        WINDOW_TITLE,
        base_url,
        width=WINDOW_SIZE[0],
        height=WINDOW_SIZE[1],
        min_size=(960, 640),
        background_color="#000000",
        confirm_close=False,
    )
    window.events.loaded += lambda: log("window loaded")
    window.events.closed += lambda: log("window closed")
    try:
        webview.start(
            debug=False,
            private_mode=False,
            storage_path=str(_data_dir() / "webview_profile"),
            icon=str(icon) if icon else None,
        )
    except Exception as exc:
        log(f"webview failed: {type(exc).__name__}: {exc}")
        _show_message(
            "无法打开窗口",
            "Kerf 桌面窗口依赖 Microsoft Edge WebView2 运行时。\n\n"
            "请安装 WebView2 后重试：\n"
            "https://developer.microsoft.com/microsoft-edge/webview2/\n\n"
            f"详细日志：{_data_dir() / 'desktop.log'}",
            error=True,
        )


def _data_dir() -> Path:
    from config import DATA_DIR

    return DATA_DIR


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="Kerf",
        description="Kerf 3D 打印工作台：默认打开桌面窗口；--remote 只启动本地服务。",
    )
    parser.add_argument("--remote", action="store_true", help="不打开窗口，只启动本地服务")
    parser.add_argument("--port", type=int, default=PREFERRED_PORT, help="首选端口（默认 8765）")
    args = parser.parse_args(argv)

    if not _try_acquire_instance():
        _notify_already_running()
        return 0

    from config import WEB_DIR

    _data_dir().mkdir(parents=True, exist_ok=True)
    log(f"starting {APP_NAME}; frozen={getattr(sys, 'frozen', False)}; web={WEB_DIR}")
    if not WEB_DIR.is_dir():
        log("web assets are missing")
        message = f"找不到前端资源目录：{WEB_DIR}\n\n请先运行 pnpm build。"
        if args.remote:
            print(message)
        else:
            _show_message("前端资源缺失", message, error=True)
        return 1

    port = _choose_port(args.port)
    base_url = f"http://127.0.0.1:{port}"
    log(f"local url: {base_url}")

    log_stream = None
    if not args.remote:
        _data_dir().mkdir(parents=True, exist_ok=True)
        log_stream = (_data_dir() / "desktop.log").open("a", encoding="utf-8", buffering=1)

    server, thread = _start_server(port, log_stream)
    exit_code = 0
    try:
        if not _wait_ready(base_url):
            log("backend failed to become ready")
            if args.remote:
                print("后端启动失败，详见 desktop.log。")
            else:
                _show_message(
                    "启动失败",
                    f"本地服务没有在预期时间内就绪。\n\n详细日志：{_data_dir() / 'desktop.log'}",
                    error=True,
                )
            exit_code = 1
            return exit_code

        if args.remote:
            print(f"Kerf 已启动：{base_url}/dev/preview/")
            print("按 Ctrl+C 停止。")
            try:
                while thread.is_alive():
                    time.sleep(0.5)
            except KeyboardInterrupt:
                pass
            return 0

        _run_window(f"{base_url}/dev/preview/")
        return 0
    finally:
        server.should_exit = True
        thread.join(timeout=6)
        if log_stream is not None:
            log_stream.close()


if __name__ == "__main__":
    raise SystemExit(main())
