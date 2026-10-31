"""统一 search_models：本地标准件库 / 历史项目 + Printables / Thingiverse / MakerWorld。

外部源全部 token 门控（env：KERF_PRINTABLES_TOKEN / KERF_THINGIVERSE_TOKEN /
KERF_MAKERWORLD_TOKEN），未配置时返回结构化 hint，绝不假装搜索过。
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import urllib.parse
from pathlib import Path

import httpx
import trimesh

from config import ASSETS_DIR, DATA_DIR

HISTORY_DIR = DATA_DIR / "history"
SEARCH_TIMEOUT_SECONDS = 15.0
DOWNLOAD_TIMEOUT_SECONDS = 60.0
CONVERTIBLE_SUFFIXES = (".stl", ".obj", ".3mf", ".glb", ".gltf", ".off", ".ply")

EXTERNAL_SOURCES = {
    "printables": {
        "label": "Printables",
        "env": "KERF_PRINTABLES_TOKEN",
        "hint": "在 printables.com 设置页生成 API Token，设为环境变量 KERF_PRINTABLES_TOKEN",
    },
    "thingiverse": {
        "label": "Thingiverse",
        "env": "KERF_THINGIVERSE_TOKEN",
        "hint": "在 thingiverse.com 开发者页面创建 App 取 App Token，设为 KERF_THINGIVERSE_TOKEN",
    },
    "makerworld": {
        "label": "MakerWorld",
        "env": "KERF_MAKERWORLD_TOKEN",
        "hint": "登录 MakerWorld 后取请求头里的 Authorization 令牌，设为 KERF_MAKERWORLD_TOKEN（非官方接口，可能随版本变动）",
    },
}


def _source_reports(query: str, sources: list[str], limit: int) -> tuple[list[dict], list[dict]]:
    results: list[dict] = []
    reports: list[dict] = []
    for source in sources:
        try:
            if source == "fasteners":
                found = fastener_results(query)
            elif source == "history":
                found = history_results(query)
            elif source in EXTERNAL_SOURCES:
                found = _external_results(source, query, limit)
            else:
                reports.append({"id": source, "ok": False, "error": f"未知来源：{source}", "hint": "", "count": 0})
                continue
            results.extend(found)
            reports.append({"id": source, "ok": True, "error": "", "hint": "", "count": len(found)})
        except Exception as error:
            reports.append(
                {"id": source, "ok": False, "error": f"{type(error).__name__}: {error}", "hint": "", "count": 0}
            )
    return results, reports


def search_models(query: str, sources: list[str] | None = None, limit: int = 12) -> dict:
    wanted = [s for s in (sources or ["fasteners", "history", *EXTERNAL_SOURCES]) if s]
    query = (query or "").strip()
    if not query:
        return {
            "ok": True,
            "query": "",
            "results": [],
            "sources": [{"id": s, "ok": True, "error": "", "hint": "", "count": 0} for s in wanted],
        }
    results, reports = _source_reports(query, wanted, max(1, min(int(limit), 24)))
    return {"ok": True, "query": query, "results": results[:limit], "sources": reports}


def fastener_results(query: str) -> list[dict]:
    data = json.loads((ASSETS_DIR / "fasteners.json").read_text(encoding="utf-8"))
    size_tokens = {token.lower() for token in re.findall(r"[Mm]\d+(?:\.\d+)?", query)}
    lowered = query.lower()
    generic = any(k in lowered for k in ("螺", "screw", "bolt", "fastener", "标准件"))
    results: list[dict] = []
    for family_id, family in data.get("families", {}).items():
        family_name = family.get("name", family_id)
        for size in family.get("sizes", {}):
            # 明确写了型号时只命中该尺寸，通用关键词仅在无型号时兜底
            if size_tokens:
                hit = size.lower() in size_tokens
            else:
                hit = generic or family_name in query
            if not hit:
                continue
            results.append(
                {
                    "id": f"{family_id}:{size}",
                    "source": "fasteners",
                    "kind": "fastener",
                    "title": f"{size} {family_name}",
                    "author": family.get("standard", ""),
                    "thumbUrl": "",
                    "pageUrl": "",
                    "meta": {
                        "standard": family.get("standard", ""),
                        "size": size,
                        "threadPitchMm": family["sizes"][size].get("threadPitchMm"),
                    },
                }
            )
    return results


def history_results(query: str) -> list[dict]:
    if not HISTORY_DIR.is_dir():
        return []
    lowered = query.lower()
    found = []
    for path in sorted(HISTORY_DIR.glob("*.scad"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if lowered in path.name.lower() or lowered in text.lower():
            found.append(
                {
                    "id": path.name,
                    "source": "history",
                    "kind": "history",
                    "title": path.stem,
                    "author": "本地",
                    "thumbUrl": "",
                    "pageUrl": "",
                    "meta": {"sizeBytes": path.stat().st_size},
                }
            )
    return found


def _external_results(source: str, query: str, limit: int) -> list[dict]:
    config = EXTERNAL_SOURCES[source]
    token = os.environ.get(config["env"], "").strip()
    if not token:
        return [
            {
                "id": "",
                "source": source,
                "kind": "notice",
                "title": f"{config['label']} 未配置访问令牌",
                "author": "",
                "thumbUrl": "",
                "pageUrl": "",
                "meta": {"hint": config["hint"]},
            }
        ]
    if source == "printables":
        return _search_printables(token, query, limit)
    if source == "thingiverse":
        return _search_thingiverse(token, query, limit)
    return _search_makerworld(token, query, limit)


def _search_printables(token: str, query: str, limit: int) -> list[dict]:
    payload = {
        "query": (
            f'query Search($term: String) {{ searchModels(search: $term, limit: {limit}) '
            "{ id name publicUrl images { filePath } } }"
        ),
        "variables": {"term": query},
    }
    response = httpx.post(
        "https://api.printables.com/graphql/",
        json=payload,
        headers={"Authorization": f"Token {token}"},
        timeout=SEARCH_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    objects = (response.json().get("data", {}) or {}).get("searchModels") or []
    results = []
    for item in objects:
        images = item.get("images") or []
        results.append(
            {
                "id": str(item.get("id", "")),
                "source": "printables",
                "kind": "model",
                "title": item.get("name", "未命名"),
                "author": "Printables",
                "thumbUrl": f"https://media.printables.com/{images[0]['filePath']}" if images else "",
                "pageUrl": item.get("publicUrl", ""),
                "meta": {},
            }
        )
    return results


def _search_thingiverse(token: str, query: str, limit: int) -> list[dict]:
    response = httpx.get(
        f"https://api.thingiverse.com/search/{urllib.parse.quote(query)}",
        params={"access_token": token, "per_page": limit},
        timeout=SEARCH_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    results = []
    for item in response.json().get("hits", []):
        results.append(
            {
                "id": str(item.get("id", "")),
                "source": "thingiverse",
                "kind": "model",
                "title": item.get("name", "未命名"),
                "author": (item.get("creator") or {}).get("name", "") if isinstance(item.get("creator"), dict) else "",
                "thumbUrl": item.get("thumbnail", "") or (item.get("thumbs") or {}).get("medium", ""),
                "pageUrl": item.get("public_url", ""),
                "meta": {},
            }
        )
    return results


def _search_makerworld(token: str, query: str, limit: int) -> list[dict]:
    response = httpx.get(
        "https://api.makerworld.com/v1/home-page/search",
        params={"keyword": query, "limit": limit},
        headers={"Authorization": f"Bearer {token}"},
        timeout=SEARCH_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    payload = response.json()
    hits = payload.get("hits") if isinstance(payload, dict) else None
    if hits is None and isinstance(payload, dict):
        hits = (payload.get("data") or {}).get("hits")
    results = []
    for item in hits or []:
        model_id = str(item.get("id", "") or item.get("model_id", ""))
        results.append(
            {
                "id": model_id,
                "source": "makerworld",
                "kind": "model",
                "title": item.get("title") or item.get("name") or "未命名",
                "author": (item.get("author") or {}).get("name", "") if isinstance(item.get("author"), dict) else "",
                "thumbUrl": item.get("cover") or item.get("cover_url") or "",
                "pageUrl": f"https://makerworld.com/zh/models/{model_id}" if model_id else "",
                "meta": {},
            }
        )
    return results


def _convert_to_glb(data: bytes, filename: str) -> tuple[str, bytes]:
    suffix = Path(filename).suffix.lower()
    loaded = trimesh.load(io.BytesIO(data), file_type=suffix.lstrip("."), force="scene")
    buffer = io.BytesIO()
    loaded.export(buffer, file_type="glb")
    stem = Path(filename).stem or "model"
    return f"{stem}.glb", buffer.getvalue()


def _download(url: str, headers: dict | None = None) -> tuple[str, bytes]:
    with httpx.stream(
        "GET", url, headers=headers or {}, timeout=DOWNLOAD_TIMEOUT_SECONDS, follow_redirects=True
    ) as response:
        response.raise_for_status()
        filename = ""
        disposition = response.headers.get("content-disposition", "")
        match = re.search(r'filename\*?=(?:"([^"]+)"|([^;]+))', disposition)
        if match:
            filename = (match.group(1) or match.group(2)).strip().strip('"')
        data = response.read()
    return filename, data


def fetch_model(source: str, resource_id: str, kind: str = "model") -> dict:
    if kind == "fastener" or source == "fasteners":
        return {
            "ok": False,
            "stage": "fetch",
            "error": "标准件不下载几何，拖入建模页会嵌入 bom() 源码",
            "hint": "",
        }
    if source == "history":
        path = (HISTORY_DIR / Path(resource_id).name).resolve()
        if path.parent != HISTORY_DIR.resolve() or not path.is_file():
            return {"ok": False, "stage": "fetch", "error": "历史项目不存在", "hint": ""}
        return {"ok": True, "kind": "history", "filename": path.name, "text": path.read_text(encoding="utf-8")}
    if source not in EXTERNAL_SOURCES:
        return {"ok": False, "stage": "fetch", "error": f"未知来源：{source}", "hint": ""}

    config = EXTERNAL_SOURCES[source]
    token = os.environ.get(config["env"], "").strip()
    if not token:
        return {"ok": False, "stage": "fetch", "error": f"{config['label']} 未配置访问令牌", "hint": config["hint"]}
    try:
        if source == "thingiverse":
            files = httpx.get(
                f"https://api.thingiverse.com/things/{urllib.parse.quote(resource_id)}/files",
                params={"access_token": token},
                timeout=SEARCH_TIMEOUT_SECONDS,
            )
            files.raise_for_status()
            entries = [f for f in files.json() if str(f.get("name", "")).lower().endswith(CONVERTIBLE_SUFFIXES)]
            if not entries:
                return {"ok": False, "stage": "fetch", "error": "该模型没有可转换的网格文件（STL/OBJ/3MF 等）", "hint": ""}
            filename, data = _download(entries[0].get("download_url", ""), {"Authorization": f"Bearer {token}"})
        elif source == "printables":
            payload = {
                "query": 'query Files($id: ID!) { model(id: $id) { downloadFiles { name url } } }',
                "variables": {"id": resource_id},
            }
            files = httpx.post(
                "https://api.printables.com/graphql/",
                json=payload,
                headers={"Authorization": f"Token {token}"},
                timeout=SEARCH_TIMEOUT_SECONDS,
            )
            files.raise_for_status()
            entries = [
                f
                for f in ((files.json().get("data", {}) or {}).get("model") or {}).get("downloadFiles") or []
                if str(f.get("name", "")).lower().endswith(CONVERTIBLE_SUFFIXES)
            ]
            if not entries:
                return {"ok": False, "stage": "fetch", "error": "该模型没有可转换的网格文件（STL/OBJ/3MF 等）", "hint": ""}
            filename, data = _download(entries[0].get("url", ""), {"Authorization": f"Token {token}"})
        else:
            response = httpx.get(
                f"https://api.makerworld.com/v1/models/{urllib.parse.quote(resource_id)}/download",
                headers={"Authorization": f"Bearer {token}"},
                timeout=DOWNLOAD_TIMEOUT_SECONDS,
                follow_redirects=True,
            )
            response.raise_for_status()
            filename = ""
            disposition = response.headers.get("content-disposition", "")
            match = re.search(r'filename\*?=(?:"([^"]+)"|([^;]+))', disposition)
            if match:
                filename = (match.group(1) or match.group(2)).strip().strip('"')
            data = response.content
            if not str(filename).lower().endswith(CONVERTIBLE_SUFFIXES):
                return {"ok": False, "stage": "fetch", "error": "MakerWorld 返回的文件不是可转换的网格格式", "hint": "该平台可能只提供专有格式"}
    except httpx.HTTPError as error:
        return {"ok": False, "stage": "fetch", "error": f"下载失败：{error}", "hint": config["hint"]}

    try:
        glb_name, glb_data = _convert_to_glb(data, filename or "model.stl")
    except Exception as error:
        return {
            "ok": False,
            "stage": "convert",
            "error": f"转换 GLB 失败：{type(error).__name__}: {error}",
            "hint": "仅支持 STL / OBJ / 3MF / GLB 等网格格式",
        }
    return {
        "ok": True,
        "kind": "model",
        "source": source,
        "filename": glb_name,
        "dataBase64": base64.b64encode(glb_data).decode("ascii"),
    }
