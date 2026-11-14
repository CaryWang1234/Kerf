from __future__ import annotations

import os
import socket
import sys
from pathlib import Path

import bus
import print_queue
import projects
import search
import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ai.router import router as ai_router
from app_version import APP_VERSION
from geometry import repair
from printers import bambu as bambu_printer
from printers import moonraker as moonraker_printer
from slicers import registry
from slicers.runner import gcode_output_dir
from config import (
    EXAMPLES_DIR,
    IS_FROZEN,
    SIDECAR_HOST,
    SIDECAR_PORT,
    WEB_DIR,
    find_openscad,
    openscad_version,
)

app = FastAPI(title="Kerf Sidecar", version=APP_VERSION)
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


class ProjectSaveRequest(BaseModel):
    project: dict


class RepairRequest(BaseModel):
    positions: list[float]
    indices: list[int]


class QueueAddRequest(BaseModel):
    kind: str
    filename: str


class QueueReorderRequest(BaseModel):
    orderedIds: list[str]


class QueueAutoAdvanceRequest(BaseModel):
    enabled: bool


@app.get("/api/health")
def health() -> dict:
    executable = find_openscad()
    return {
        "ok": True,
        "service": "kerf-sidecar",
        "version": APP_VERSION,
        "python": sys.version.split()[0],
        "openscad": {
            "available": executable is not None,
            "path": executable,
            "version": openscad_version(executable),
        },
    }


@app.get("/api/projects")
def projects_list() -> dict:
    return {"ok": True, "projects": projects.list_projects()}


@app.get("/api/projects/last")
def projects_last() -> dict:
    return {"ok": True, "project": projects.last_project()}


@app.get("/api/projects/{project_id}")
def projects_get(project_id: str) -> dict:
    try:
        record = projects.load_project(project_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if record is None:
        raise HTTPException(status_code=404, detail="项目不存在")
    return {"ok": True, "project": record}


@app.post("/api/projects")
def projects_save(request: ProjectSaveRequest) -> dict:
    try:
        entry = projects.save_project(request.project)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "project": entry}


@app.delete("/api/projects/{project_id}")
def projects_delete(project_id: str) -> dict:
    try:
        deleted = projects.delete_project(project_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="项目不存在")
    return {"ok": True}


@app.get("/api/model/default")
def default_model() -> dict:
    path = EXAMPLES_DIR / "phone-holder.scad"
    return {
        "ok": True,
        "name": path.name,
        "source": path.read_text(encoding="utf-8"),
    }


@app.get("/api/commands")
def commands() -> dict:
    """动作总线的映射表：UI 入口 → HTTP 端点 → 命令 → 是否模型可见/需确认。"""
    return {"ok": True, "commands": bus.catalog()}


@app.post("/api/params")
def extract_params(request: ParamsRequest) -> dict:
    return bus.run_sync("extract_params", {"source": request.source})


@app.post("/api/render")
def render(request: RenderRequest) -> dict:
    return bus.run_sync(
        "render_source",
        {
            "source": request.source,
            "params": request.params,
            "withImages": request.with_images,
            "kernel": request.kernel,
        },
    )


@app.post("/api/fasteners/lookup")
def fastener_lookup(request: FastenerRequest) -> dict:
    return bus.run_sync("lookup_fastener", {"family": request.family, "spec": request.spec})


@app.get("/api/models/search")
def models_search(q: str = "", sources: str = "", limit: int = 12) -> dict:
    return bus.run_sync("search_models", {"query": q, "sources": sources, "limit": limit})


@app.post("/api/models/fetch")
def models_fetch(request: ModelFetchRequest) -> dict:
    return bus.run_sync(
        "fetch_model", {"source": request.source, "id": request.id, "kind": request.kind}
    )


@app.post("/api/history")
def save_history(request: HistorySaveRequest) -> dict:
    return bus.run_sync("save_history", {"name": request.name, "source": request.source})


@app.post("/api/bom")
def generate_bom(request: BomRequest) -> dict:
    return bus.run_sync(
        "generate_bom",
        {
            "parts": request.parts,
            "purchased": request.purchased,
            "dirty": request.dirty,
            "includePurchased": request.includePurchased,
        },
    )


@app.post("/api/bom/export")
def bom_export(request: BomExportRequest) -> Response:
    result = bus.run_sync(
        "export_bom",
        {"format": request.format, "rows": request.rows, "title": request.title},
    )
    if not result.get("ok"):
        raise HTTPException(status_code=400, detail=result.get("error", "导出失败"))
    return Response(
        content=result["content"],
        media_type=result["mediaType"],
        headers={"content-disposition": result["contentDisposition"]},
    )


@app.get("/api/model/{name}")
def model_by_name(name: str) -> dict:
    safe_name = Path(name).name
    path = (EXAMPLES_DIR / safe_name).resolve()
    if path.parent != EXAMPLES_DIR.resolve() or path.suffix != ".scad" or not path.is_file():
        return {"ok": False, "stage": "read", "error": "示例模型不存在", "hint": ""}
    return {"ok": True, "name": path.name, "source": path.read_text(encoding="utf-8")}


@app.get("/api/printers/bambu/status")
async def bambu_status() -> dict:
    return await bus.run("printer_status", {"kind": "bambu"})


@app.post("/api/printers/bambu/action/{action}")
async def bambu_action(action: str, request: PrinterActionRequest) -> dict:
    return await bus.run(
        "printer_action", {"kind": "bambu", "action": action, "remotePath": request.remotePath}
    )


@app.post("/api/printers/bambu/upload")
async def bambu_upload(file: UploadFile = File(...)) -> dict:
    data = await file.read()
    return await bus.run(
        "printer_upload",
        {"kind": "bambu", "filename": file.filename or "upload.gcode", "data": data},
    )


@app.get("/api/printers/moonraker/status")
async def moonraker_status() -> dict:
    return await bus.run("printer_status", {"kind": "moonraker"})


@app.post("/api/printers/moonraker/action/{action}")
async def moonraker_action(action: str, request: PrinterActionRequest) -> dict:
    return await bus.run(
        "printer_action", {"kind": "moonraker", "action": action, "remotePath": request.remotePath}
    )


@app.post("/api/printers/moonraker/upload")
async def moonraker_upload(file: UploadFile = File(...)) -> dict:
    data = await file.read()
    return await bus.run(
        "printer_upload",
        {"kind": "moonraker", "filename": file.filename or "upload.gcode", "data": data},
    )


@app.get("/api/slicers")
def slicers() -> dict:
    return bus.run_sync("slicer_catalog", {})


@app.get("/api/setup")
def setup() -> dict:
    """配置向导：只报告“配没配”，绝不回显令牌/路径里的敏感值。"""
    engines = registry.discover_engines()
    selection = registry.resolve_selection(engines)
    bridge, bridge_error = bambu_printer.load_bridge()
    moon_url = moonraker_printer.base_url()
    return {
        "ok": True,
        "slicers": {
            "ready": bool(selection.get("ready")),
            "engineLabel": selection.get("engineLabel") or "",
            "hint": selection.get("hint") or "",
            "engines": [{"id": engine.id, "label": engine.label} for engine in engines],
        },
        "printers": {
            "bambu": {
                "configured": bridge is not None,
                "env": "BAMBU_SDK_BRIDGE",
                "error": bridge_error,
                "hint": "设置为 module:factory，指向官方 SDK 封装；X2D 局域网直连需要设备证书与开发者模式，本地访问码 MQTT 不可用",
            },
            "moonraker": {
                "configured": moon_url is not None,
                "env": "KERF_MOONRAKER_URL",
                "error": "" if moon_url else "KERF_MOONRAKER_URL 未配置",
                "hint": "例如 KERF_MOONRAKER_URL=http://10.0.0.50:7125",
            },
        },
        "sources": [
            {
                "id": key,
                "label": value["label"],
                "env": value["env"],
                "hint": value["hint"],
                "configured": bool(os.environ.get(value["env"], "").strip()),
            }
            for key, value in search.EXTERNAL_SOURCES.items()
        ],
    }


@app.put("/api/slicers/settings")
def update_slicer_settings(request: SlicerSettingsUpdate) -> dict:
    return bus.run_sync("slicer_settings", request.model_dump(exclude_unset=True))


@app.post("/api/plate")
def plate(request: PlateRequest) -> dict:
    return bus.run_sync("plate", {"assembly": request.assembly, "bedMm": request.bedMm})


@app.post("/api/slice")
def slice_plate(request: SliceRequest) -> dict:
    return bus.run_sync(
        "slice",
        {
            "assembly": request.assembly,
            "partName": request.partName,
            "bedMm": request.bedMm,
        },
    )


@app.post("/api/repair")
def repair_mesh(request: RepairRequest) -> dict:
    return repair.repair_payload(request.positions, request.indices)


@app.get("/api/gcode")
def list_gcode() -> dict:
    directory = gcode_output_dir()
    items: list[dict] = []
    if directory.is_dir():
        for path in directory.glob("*.gcode"):
            if not path.is_file():
                continue
            stat = path.stat()
            items.append(
                {
                    "filename": path.name,
                    "bytes": stat.st_size,
                    "updatedAt": int(stat.st_mtime * 1000),
                }
            )
    items.sort(key=lambda item: item["updatedAt"], reverse=True)
    return {"ok": True, "items": items[:20]}


@app.get("/api/gcode/{filename}")
def download_gcode(filename: str) -> FileResponse:
    directory = gcode_output_dir().resolve()
    target = (directory / filename).resolve()
    # 只允许下载切片输出目录内的文件，防路径穿越
    if target.parent != directory or not target.is_file():
        raise HTTPException(status_code=404, detail="G-code 不存在")
    return FileResponse(target, filename=filename, media_type="application/octet-stream")


@app.get("/api/queue")
async def queue_list() -> dict:
    return {"ok": True, **await print_queue.get_queue()}


@app.post("/api/queue")
async def queue_add(request: QueueAddRequest) -> dict:
    try:
        item = await print_queue.locked_mutation(print_queue.add_item, request.kind, request.filename)
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    return {"ok": True, "item": item}


@app.delete("/api/queue/{item_id}")
async def queue_remove(item_id: str) -> dict:
    try:
        await print_queue.locked_mutation(print_queue.remove_item, item_id)
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    return {"ok": True}


@app.post("/api/queue/reorder")
async def queue_reorder(request: QueueReorderRequest) -> dict:
    try:
        await print_queue.locked_mutation(print_queue.reorder, request.orderedIds)
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    return {"ok": True}


@app.post("/api/queue/auto-advance")
async def queue_auto_advance(request: QueueAutoAdvanceRequest) -> dict:
    await print_queue.locked_mutation(print_queue.set_auto_advance, request.enabled)
    return {"ok": True, "autoAdvance": request.enabled}


@app.post("/api/queue/{item_id}/start")
async def queue_start(item_id: str) -> dict:
    try:
        item = await print_queue.start_item(item_id)
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    return {"ok": item["status"] == "printing", "item": item, "error": item.get("error")}


@app.post("/api/queue/{item_id}/cancel")
async def queue_cancel(item_id: str) -> dict:
    try:
        item = await print_queue.cancel_item(item_id)
    except ValueError as error:
        return {"ok": False, "error": str(error)}
    return {"ok": True, "item": item}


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
