from __future__ import annotations

import sys


def configure_stdio() -> None:
    """Windows 控制台默认 cp936，统一成 UTF-8，避免中文 JSON 乱码。"""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8")
