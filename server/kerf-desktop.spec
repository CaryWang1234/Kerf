# -*- mode: python ; coding: utf-8 -*-
"""Kerf 桌面版（pywebview 窗口）PyInstaller 配置。

由 scripts/package-desktop.mjs 调用；手工构建时需先 next export 生成 out/：
  set KERF_REPO_ROOT=<repo>
  python -m uv run --directory server python -m PyInstaller kerf-desktop.spec \
      --noconfirm --clean --distpath ../dist --workpath ../build/desktop
"""

import os
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs, collect_submodules

ROOT = Path(os.environ.get("KERF_REPO_ROOT", Path.cwd().resolve().parent)).resolve()
SERVER = ROOT / "server"
# scripts/package-desktop.mjs 按 package.json 的版本生成；手工构建缺文件时跳过版本资源。
VERSION_INFO = os.environ.get("KERF_VERSION_INFO", "")


def _safe(collector, package):
    try:
        return collector(package)
    except Exception:
        return []


clr_data = _safe(collect_data_files, "clr_loader")
cffi_data = _safe(collect_data_files, "cffi")
clr_libs = _safe(collect_dynamic_libs, "clr_loader")

hiddenimports = [
    "manifold3d",
    "multipart",
    "python_multipart",
    # pywebview Windows 后端（EdgeChromium / WebView2）
    "webview.platforms.edgechromium",
    "webview.platforms.winforms",
    "pythonnet",
    "clr",
    "clr_loader",
    "clr_loader.hostfxr",
    "clr_loader.netfx",
    "clr_loader.mono",
    "clr_loader.ffi",
    "clr_loader.types",
    "clr_loader.util",
    "cffi",
    "_cffi_backend",
]
hiddenimports += collect_submodules("uvicorn")
# trimesh.repair.fill_holes 惰性导入 networkx，静态分析追不到，需显式收集
hiddenimports += _safe(collect_submodules, "networkx")

datas = [
    (str(ROOT / "out"), "web"),
    (str(SERVER / "examples"), "examples"),
    (str(SERVER / "data" / "fasteners.json"), "data"),
    (str(ROOT / "assets" / "kerf.ico"), "."),
] + clr_data + cffi_data

a = Analysis(
    [str(SERVER / "desktop.py")],
    pathex=[str(SERVER)],
    binaries=clr_libs,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    runtime_hooks=[],
    excludes=["mcp", "pytest", "tkinter"],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="Kerf",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    icon=[str(ROOT / "assets" / "kerf.ico")],
    version=VERSION_INFO if VERSION_INFO and Path(VERSION_INFO).is_file() else None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="Kerf",
)
