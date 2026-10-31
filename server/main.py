from __future__ import annotations

import socket
import sys
from pathlib import Path

import uvicorn
from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ai.router import router as ai_router
from config import (
    EXAMPLES_DIR,
    IS_FROZEN,
    SIDECAR_HOST,
    SIDECAR_PORT,
    WEB_DIR,
    find_openscad,
    openscad_version,
)
from plate import nest, summarize_plate, wire_items
from printers import bambu as bambu_printer
from printers import moonraker as moonraker_printer
from slicers import orca
from tools import extract_params as extract_params_tool
from tools import lookup_fastener as lookup_fastener_tool
from tools import render_model as render_model_tool

app = FastAPI(title="Kerf Sidecar", version="0.1.0")
app.include_router(ai_router)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1):\d+",
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def static_cache_headers(request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/_next/static/"):
        response.headers["cache-control"] = "public, max-age=31536000, immutable"
    return response


class ParamsRequest(BaseModel):
    source: str


class RenderRequest(BaseModel):
    source: str
    params: dict[str, float] = Field(default_factory=dict)
    with_images: bool = False
    kernel: str = "scad"


class FastenerRequest(BaseModel):
    family: str = "socket_head_cap"
    spec: str


class PrinterActionRequest(BaseModel):
    remotePath: str | None = None


class PlateRequest(BaseModel):
    assembly: dict


class SliceRequest(PlateRequest):
    partName: str = "plate"


@app.get("/api/health")
def health() -> dict:
    executable = find_openscad()
    return {
        "ok": True,
        "service": "kerf-sidecar",
        "version": "0.1.0",
        "python": sys.version.split()[0],
        "openscad": {
            "available": executable is not None,
            "path": executable,
            "version": openscad_version(executable),
        },
    }


@app.get("/api/model/default")
def default_model() -> dict:
    path = EXAMPLES_DIR / "phone-holder.scad"
    return {
        "ok": True,
        "name": path.name,
        "source": path.read_text(encoding="utf-8"),
    }


@app.post("/api/params")
def extract_params(request: ParamsRequest) -> dict:
    try:
        return {"ok": True, "params": extract_params_tool.extract_params(request.source)}
    except Exception as error:
        return {"ok": False, "stage": "params", "error": f"{type(error).__name__}: {error}", "hint": ""}


@app.post("/api/render")
def render(request: RenderRequest) -> dict:
    return render_model_tool.render_model(
        request.kernel,
        request.source,
        request.params,
        with_images=request.with_images,
    )


@app.post("/api/fasteners/lookup")
def fastener_lookup(request: FastenerRequest) -> dict:
    return lookup_fastener_tool.lookup_fastener(request.family, request.spec)


@app.get("/api/model/{name}")
def model_by_name(name: str) -> dict:
    safe_name = Path(name).name
    path = (EXAMPLES_DIR / safe_name).resolve()
    if path.parent != EXAMPLES_DIR.resolve() or path.suffix != ".scad" or not path.is_file():
        return {"ok": False, "stage": "read", "error": "示例模型不存在", "hint": ""}
    return {"ok": True, "name": path.name, "source": path.read_text(encoding="utf-8")}


@app.get("/api/printers/bambu/status")
def bambu_status() -> dict:
    return bambu_printer.status()


@app.post("/api/printers/bambu/action/{action}")
def bambu_action(action: str, request: PrinterActionRequest) -> dict:
    return bambu_printer.action(action, request.remotePath)


@app.post("/api/printers/bambu/upload")
async def bambu_upload(file: UploadFile = File(...)) -> dict:
    data = await file.read()
    return bambu_printer.upload(file.filename or "upload.gcode", data)


@app.get("/api/printers/moonraker/status")
async def moonraker_status() -> dict:
    return await moonraker_printer.moonraker_status()


@app.post("/api/printers/moonraker/action/{action}")
async def moonraker_action(action: str, request: PrinterActionRequest) -> dict:
    return await moonraker_printer.moonraker_action(action, request.remotePath)


@app.post("/api/printers/moonraker/upload")
async def moonraker_upload(file: UploadFile = File(...)) -> dict:
    data = await file.read()
    return await moonraker_printer.moonraker_upload(file.filename or "upload.gcode", data)


@app.post("/api/plate")
def plate(request: PlateRequest) -> dict:
    try:
        items = wire_items(request.assembly)
        if not items:
            return {"ok": False, "stage": "plate", "error": "装配中没有可排盘的实例", "hint": ""}
        return summarize_plate(items, nest(items))
    except Exception as error:
        return {
            "ok": False,
            "stage": "plate",
            "error": f"{type(error).__name__}: {error}",
            "hint": getattr(error, "hint", ""),
        }


@app.post("/api/slice")
def slice_plate(request: SliceRequest) -> dict:
    try:
        items = wire_items(request.assembly)
        if not items:
            return {"ok": False, "stage": "slice", "error": "装配中没有可切片的实例", "hint": ""}
        return orca.slice_plate(items, str(request.assembly.get("id", "assembly")), request.partName)
    except Exception as error:
        return {
            "ok": False,
            "stage": "slice",
            "error": f"{type(error).__name__}: {error}",
            "hint": getattr(error, "hint", ""),
        }


if WEB_DIR.is_dir():
    @app.get("/", include_in_schema=False)
    def app_root() -> RedirectResponse:
        return RedirectResponse("/dev/preview/")

    # 必须放在所有 API 路由之后：桌面安装包由同一进程同时托管前端与接口。
    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")


def _port_in_use(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.4):
            return True
    except OSError:
        return False


if __name__ == "__main__":
    if _port_in_use(SIDECAR_HOST, SIDECAR_PORT):
        print(
            f"[kerf] 端口 {SIDECAR_PORT} 已被占用，Kerf sidecar 可能已经在运行。",
            flush=True,
        )
        print(
            f"[kerf] 打开 http://{SIDECAR_HOST}:{SIDECAR_PORT}/api/health 确认；"
            "如需重启，先关闭旧的 sidecar 窗口。",
            flush=True,
        )
        if IS_FROZEN and "--no-pause" not in sys.argv:
            input("按回车键退出…")
        raise SystemExit(1)
    uvicorn.run(app, host=SIDECAR_HOST, port=SIDECAR_PORT)
