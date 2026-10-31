from __future__ import annotations

import socket
import sys
import urllib.parse
from pathlib import Path

import search as search_module
import uvicorn
from bom import to_csv, to_spreadsheetml
from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, Response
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
from slicers import registry as slicer_registry
from slicers import runner as slicer_runner
from tools import extract_params as extract_params_tool
from tools import generate_bom as generate_bom_tool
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
    bedMm: float | None = None


class SliceRequest(PlateRequest):
    partName: str = "plate"


class SlicerSettingsUpdate(BaseModel):
    engine: str | None = None
    machine: str | None = None
    process: str | None = None
    filament: str | None = None
    overrides: dict | None = None


class ModelFetchRequest(BaseModel):
    source: str
    id: str
    kind: str = "model"


class HistorySaveRequest(BaseModel):
    name: str
    source: str


class BomRequest(BaseModel):
    parts: list[dict] = Field(default_factory=list)
    purchased: list[dict] = Field(default_factory=list)
    dirty: bool = False
    includePurchased: bool = True


class BomExportRequest(BaseModel):
    format: str = "csv"
    rows: list[dict] = Field(default_factory=list)
    title: str = "BOM"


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


@app.get("/api/models/search")
def models_search(q: str = "", sources: str = "", limit: int = 12) -> dict:
    wanted = [s.strip() for s in sources.split(",") if s.strip()] or None
    try:
        return search_module.search_models(q, sources=wanted, limit=limit)
    except Exception as error:
        return {"ok": False, "stage": "search", "error": f"{type(error).__name__}: {error}", "hint": ""}


@app.post("/api/models/fetch")
def models_fetch(request: ModelFetchRequest) -> dict:
    return search_module.fetch_model(request.source, request.id, request.kind)


@app.post("/api/history")
def save_history(request: HistorySaveRequest) -> dict:
    safe_name = Path(request.name).name
    if not safe_name.endswith(".scad"):
        safe_name = f"{Path(safe_name).stem or 'project'}.scad"
    history_dir = search_module.HISTORY_DIR
    history_dir.mkdir(parents=True, exist_ok=True)
    path = history_dir / safe_name
    try:
        path.write_text(request.source, encoding="utf-8")
    except OSError as error:
        return {"ok": False, "stage": "history", "error": f"{type(error).__name__}: {error}", "hint": ""}
    return {"ok": True, "name": safe_name, "path": str(path)}


@app.post("/api/bom")
def generate_bom(request: BomRequest) -> dict:
    return generate_bom_tool.generate_bom(
        request.parts,
        request.purchased,
        dirty=request.dirty,
        include_purchased=request.includePurchased,
    )


@app.post("/api/bom/export")
def bom_export(request: BomExportRequest) -> Response:
    if request.format == "xlsx":
        content = to_spreadsheetml(request.rows, title=request.title)
        media = "application/vnd.ms-excel"
        ext = "xls"
    else:
        content = to_csv(request.rows)
        media = "text/csv"
        ext = "csv"
    filename = f"{Path(request.title).stem or 'bom'}.{ext}"
    quoted = urllib.parse.quote(filename)
    return Response(
        content=content,
        media_type=f"{media}; charset=utf-8",
        headers={"content-disposition": f"attachment; filename*=UTF-8''{quoted}"},
    )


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


@app.get("/api/slicers")
def slicers() -> dict:
    return slicer_registry.catalog_payload()


@app.put("/api/slicers/settings")
def update_slicer_settings(request: SlicerSettingsUpdate) -> dict:
    try:
        snapshot = slicer_registry.update_selection(request.model_dump(exclude_unset=True))
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    payload = slicer_registry.catalog_payload()
    return {"ok": True, "settings": snapshot, "engines": payload.get("engines", [])}


@app.post("/api/plate")
def plate(request: PlateRequest) -> dict:
    try:
        bed_mm = request.bedMm if request.bedMm and 100 <= request.bedMm <= 500 else None
        items = wire_items(request.assembly)
        if not items:
            return {"ok": False, "stage": "plate", "error": "装配中没有可排盘的实例", "hint": ""}
        effective_bed = bed_mm or 220.0
        return summarize_plate(items, nest(items, effective_bed), effective_bed)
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
        bed_mm = request.bedMm if request.bedMm and 100 <= request.bedMm <= 500 else None
        items = wire_items(request.assembly)
        if not items:
            return {"ok": False, "stage": "slice", "error": "装配中没有可切片的实例", "hint": ""}
        return slicer_runner.slice_plate(
            items,
            str(request.assembly.get("id", "assembly")),
            request.partName,
            bed_mm=bed_mm,
        )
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
