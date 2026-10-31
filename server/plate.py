from __future__ import annotations

import hashlib
import math
import re
import zipfile
from dataclasses import dataclass
from io import BytesIO
from xml.sax.saxutils import escape

from kernels.scad import KernelError

BED_SIZE_MM = 220.0
BED_MARGIN_MM = 5.0
SPACING_MM = 5.0


@dataclass
class PlateItem:
    instance_id: str
    part_id: str
    name: str
    material_id: str
    positions: list[float]
    indices: list[int]
    width_mm: float
    depth_mm: float
    height_mm: float
    min_x_mm: float
    min_y_mm: float
    min_z_mm: float


def nest(items: list[PlateItem], bed_mm: float = BED_SIZE_MM) -> list[dict]:
    """按材料分组、尺寸降序的确定性 shelf packing。

    返回每个 instance 的平移量；不旋转，间距 ≥5mm，离热床边缘 5mm。
    """
    placements: list[dict] = []
    groups: dict[str, list[PlateItem]] = {}
    for item in items:
        groups.setdefault(item.material_id, []).append(item)

    cursor_y = BED_MARGIN_MM
    for material_id in sorted(groups):
        group = sorted(groups[material_id], key=lambda item: (-max(item.width_mm, item.depth_mm), item.instance_id))
        cursor_x = BED_MARGIN_MM
        row_depth = 0.0
        for item in group:
            if cursor_x + item.width_mm > bed_mm - BED_MARGIN_MM:
                cursor_x = BED_MARGIN_MM
                cursor_y += row_depth + SPACING_MM
                row_depth = 0.0
            if cursor_y + item.depth_mm > bed_mm - BED_MARGIN_MM:
                raise KernelError(
                    "nest",
                    "零件排不下 220×220 热床",
                    hint=f"材料 {material_id} 分组排盘失败；减少零件或缩小尺寸",
                )
            placements.append(
                {
                    "instanceId": item.instance_id,
                    "materialId": material_id,
                    "offsetMm": [
                        cursor_x - item.min_x_mm,
                        cursor_y - item.min_y_mm,
                        -item.min_z_mm,
                    ],
                }
            )
            cursor_x += item.width_mm + SPACING_MM
            row_depth = max(row_depth, item.depth_mm)
    return placements


def build_3mf(items: list[PlateItem], placements: list[dict]) -> bytes:
    by_instance = {item.instance_id: item for item in items}
    vertices_xml: list[str] = []
    triangles_xml: list[str] = []
    objects_xml: list[str] = []
    build_xml: list[str] = []

    for index, placement in enumerate(placements, start=1):
        item = by_instance[placement["instanceId"]]
        mesh_object = index * 2 - 1
        wrapper_object = index * 2
        offset = placement["offsetMm"]

        vertices_xml.append(f'<object id="{mesh_object}" type="model"><mesh><vertices>')
        for vertex in range(0, len(item.positions), 3):
            vertices_xml.append(
                f'<vertex x="{_fmt(item.positions[vertex])}" y="{_fmt(item.positions[vertex + 1])}" '
                f'z="{_fmt(item.positions[vertex + 2])}"/>'
            )
        vertices_xml.append("</vertices><triangles>")
        for triangle in range(0, len(item.indices), 3):
            vertices_xml.append(
                f'<triangle v1="{item.indices[triangle]}" v2="{item.indices[triangle + 1]}" '
                f'v3="{item.indices[triangle + 2]}"/>'
            )
        vertices_xml.append("</triangles></mesh></object>")

        objects_xml.append(
            f'<object id="{wrapper_object}" type="model"><components>'
            f'<component objectid="{mesh_object}" '
            f'transform="1 0 0 0 1 0 0 0 1 {_fmt(offset[0])} {_fmt(offset[1])} {_fmt(offset[2])}"/>'
            f"</components></object>"
        )
        build_xml.append(f'<item objectid="{wrapper_object}"/>')

    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" xml:lang="en-US" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        f"<resources>{''.join(vertices_xml)}{''.join(objects_xml)}</resources>"
        f"<build>{''.join(build_xml)}</build></model>"
    )

    content_types = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
        "</Types>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Target="/3D/3dmodel.model" Id="rel0" '
        'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
        "</Relationships>"
    )

    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("_rels/.rels", rels)
        archive.writestr("3D/3dmodel.model", model)
    return buffer.getvalue()


def gcode_filename(assembly_id: str, part_name: str, gcode: bytes) -> str:
    safe_assembly = _safe_component(assembly_id)
    safe_part = _safe_component(part_name) or "plate"
    digest = hashlib.sha256(gcode).hexdigest()[:8]
    return f"{safe_assembly}_{safe_part}_{digest}.gcode"


def wire_items(assembly: dict) -> list[PlateItem]:
    """从 Assembly wire JSON 计算每个 instance 的世界包围盒。"""
    parts = {part["id"]: part for part in assembly.get("parts", [])}
    items: list[PlateItem] = []
    for instance in assembly.get("instances", []):
        part = parts.get(instance["partId"])
        if part is None:
            continue
        qty = int(instance.get("qty", 1) or 1)
        mesh = part.get("canonicalMesh", {})
        positions = [float(value) for value in mesh.get("positions", [])]
        indices = [int(value) for value in mesh.get("indices", [])]
        matrix = [float(value) for value in instance.get("transform", [])]
        transformed = _transform_positions(positions, matrix)
        if not transformed:
            continue
        xs = transformed[0::3]
        ys = transformed[1::3]
        zs = transformed[2::3]
        for copy in range(qty):
            items.append(
                PlateItem(
                    instance_id=f"{instance['id']}#{copy + 1}" if qty > 1 else instance["id"],
                    part_id=part["id"],
                    name=part.get("name", "part"),
                    material_id=part.get("material", {}).get("id", "unassigned"),
                    positions=transformed,
                    indices=indices,
                    width_mm=max(xs) - min(xs),
                    depth_mm=max(ys) - min(ys),
                    height_mm=max(zs) - min(zs),
                    min_x_mm=min(xs),
                    min_y_mm=min(ys),
                    min_z_mm=min(zs),
                )
            )
    return items


def _transform_positions(positions: list[float], matrix: list[float]) -> list[float]:
    if len(matrix) != 16 or len(positions) % 3 != 0:
        return []
    output: list[float] = []
    for index in range(0, len(positions), 3):
        x, y, z = positions[index], positions[index + 1], positions[index + 2]
        output.extend(
            [
                matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
                matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
                matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
            ]
        )
    return output


def _fmt(value: float) -> str:
    if not math.isfinite(value):
        raise KernelError("plate", "几何包含非有限坐标")
    return f"{value:.4f}".rstrip("0").rstrip(".")


def _safe_component(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", value).strip("._-")
    return cleaned[:64]


def summarize_plate(
    items: list[PlateItem],
    placements: list[dict],
    bed_mm: float = BED_SIZE_MM,
) -> dict:
    by_instance = {item.instance_id: item for item in items}
    return {
        "ok": True,
        "bedMm": bed_mm,
        "spacingMm": SPACING_MM,
        "items": [
            {
                "instanceId": placement["instanceId"],
                "materialId": placement["materialId"],
                "offsetMm": placement["offsetMm"],
                "widthMm": by_instance[placement["instanceId"]].width_mm,
                "depthMm": by_instance[placement["instanceId"]].depth_mm,
                "heightMm": by_instance[placement["instanceId"]].height_mm,
            }
            for placement in placements
        ],
        "count": len(placements),
        "totalTriangles": sum(len(item.indices) // 3 for item in items),
    }
