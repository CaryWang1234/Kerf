"""BOM 确定性管线：解析 BOM_ITEM echo 行 → 同名合并 → 分区行号 → 导出。

数量只来自源码 bom() 宏与装配 Instance，禁止任何估算（CLAUDE.md §8.3）。
"""
from __future__ import annotations

import csv
import io
import re
import xml.sax.saxutils as saxutils

# OpenSCAD echo 字符串会带引号：ECHO: "BOM_ITEM|名称|数量"
BOM_LINE_PATTERN = re.compile(
    r'ECHO:\s*"?\s*BOM_ITEM\|(?P<name>.+?)\|(?P<qty>\d+(?:\.\d+)?)"?\s*$'
)


def parse_bom_lines(text: str) -> list[dict]:
    """从 OpenSCAD 控制台输出提取 BOM_ITEM 行；保留出现顺序，不合并。"""
    items: list[dict] = []
    for line in (text or "").splitlines():
        match = BOM_LINE_PATTERN.search(line)
        if not match:
            continue
        qty = float(match.group("qty"))
        items.append(
            {
                "name": match.group("name").strip(),
                "qty": int(qty) if qty.is_integer() else qty,
            }
        )
    return items


def merge_bom_items(items: list[dict]) -> list[dict]:
    """同名 qty 累加，首次出现顺序保留；整数化输出。"""
    merged: dict[str, dict] = {}
    order: list[str] = []
    for item in items:
        name = str(item.get("name", "")).strip()
        if not name:
            continue
        try:
            qty = float(item.get("qty", 1) or 1)
        except (TypeError, ValueError):
            qty = 1.0
        if name not in merged:
            merged[name] = {"name": name, "qty": 0.0}
            order.append(name)
        merged[name]["qty"] += qty
    rows = []
    for name in order:
        qty = merged[name]["qty"]
        rows.append({"name": name, "qty": int(qty) if qty.is_integer() else qty})
    return rows


def build_bom_rows(
    printable: list[dict],
    purchased: list[dict],
    include_purchased: bool = True,
) -> list[dict]:
    """需打印（装配零件）+ 需采购（bom() 项）统一编号；no 从 1 连续递增。"""
    rows: list[dict] = []
    for part in printable:
        rows.append(
            {
                "no": len(rows) + 1,
                "name": str(part.get("name", "未命名零件")),
                "kind": "print",
                "qty": int(part.get("qty", 1)),
            }
        )
    if include_purchased:
        for item in merge_bom_items(purchased):
            rows.append(
                {
                    "no": len(rows) + 1,
                    "name": item["name"],
                    "kind": "purchase",
                    "qty": int(item["qty"]) if isinstance(item["qty"], float) and item["qty"].is_integer() else item["qty"],
                }
            )
    return rows


CSV_HEADERS = ("no", "name", "kind", "qty")
KIND_LABELS = {"print": "需打印", "purchase": "需采购"}

# CSV 公式注入防护：以这些字符开头的文本单元格前加单引号（Excel/WPS 约定）
_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def _safe_csv_cell(value: object) -> object:
    if isinstance(value, str) and value.startswith(_CSV_FORMULA_PREFIXES):
        return f"'{value}"
    return value


def to_csv(rows: list[dict]) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(["序号", "名称", "类型", "数量"])
    for row in rows:
        writer.writerow(
            [
                row["no"],
                _safe_csv_cell(row["name"]),
                _safe_csv_cell(KIND_LABELS.get(row["kind"], row["kind"])),
                row["qty"],
            ]
        )
    return buffer.getvalue()


def to_spreadsheetml(rows: list[dict], title: str = "BOM") -> str:
    """Excel 2003 XML（SpreadsheetML）——零依赖的 xlsx 替代，Excel/WPS 直接打开。"""
    def cell(value: object) -> str:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return f'<Cell><Data ss:Type="Number">{value}</Data></Cell>'
        return f'<Cell><Data ss:Type="String">{saxutils.escape(str(value))}</Data></Cell>'

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<?mso-application progid="Excel.Sheet"?>',
        '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"',
        ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
        f"<Worksheet ss:Name={saxutils.quoteattr(title[:31] or 'BOM')}>",
        "<Table>",
    ]
    lines.append("<Row>" + cell("序号") + cell("名称") + cell("类型") + cell("数量") + "</Row>")
    for row in rows:
        lines.append(
            "<Row>"
            + cell(row["no"])
            + cell(row["name"])
            + cell(KIND_LABELS.get(row["kind"], row["kind"]))
            + cell(row["qty"])
            + "</Row>"
        )
    lines.extend(["</Table>", "</Worksheet>", "</Workbook>"])
    return "\n".join(lines)
