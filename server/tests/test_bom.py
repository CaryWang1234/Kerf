from __future__ import annotations

import bom
from tools import generate_bom as generate_bom_tool


def test_parse_bom_lines_extracts_echo_items():
    text = (
        "ECHO: BOM_ITEM|M3 内六角圆柱头螺钉|4\n"
        "Compiling design (CSG Tree generation)...\n"
        "ERROR: Parser error\n"
        "ECHO:  bom_item|M2|1\n"
    )
    items = bom.parse_bom_lines(text)
    assert items == [{"name": "M3 内六角圆柱头螺钉", "qty": 4}]


def test_parse_bom_lines_keeps_duplicates_in_order():
    text = "ECHO: BOM_ITEM|M3 垫片|1\nECHO: BOM_ITEM|M3 垫片|2\n"
    items = bom.parse_bom_lines(text)
    assert [item["qty"] for item in items] == [1, 2]


def test_merge_bom_items_sums_same_name():
    merged = bom.merge_bom_items(
        [{"name": "M3 螺钉", "qty": 1}, {"name": "M3 螺钉", "qty": 3}, {"name": "M4 螺钉", "qty": 2}]
    )
    assert merged == [{"name": "M3 螺钉", "qty": 4}, {"name": "M4 螺钉", "qty": 2}]


def test_build_bom_rows_numbers_print_first_then_purchase():
    rows = bom.build_bom_rows(
        [{"name": "外壳", "qty": 1}, {"name": "盖板", "qty": 2}],
        [{"name": "M3 内六角圆柱头螺钉", "qty": 4}],
    )
    assert [row["no"] for row in rows] == [1, 2, 3]
    assert [row["kind"] for row in rows] == ["print", "print", "purchase"]
    assert rows[2]["qty"] == 4


def test_build_bom_rows_can_exclude_purchased():
    rows = bom.build_bom_rows([{"name": "外壳", "qty": 1}], [{"name": "M3", "qty": 4}], include_purchased=False)
    assert len(rows) == 1 and rows[0]["kind"] == "print"


def test_to_csv_uses_chinese_headers_and_crlf():
    rows = bom.build_bom_rows([{"name": "外壳", "qty": 1}], [])
    csv_text = bom.to_csv(rows)
    assert csv_text.startswith("序号,名称,类型,数量\r\n")
    assert "1,外壳,需打印,1\r\n" in csv_text


def test_to_csv_neutralizes_formula_injection():
    rows = bom.build_bom_rows(
        [],
        [{"name": "=HYPERLINK(\"http://evil\")", "qty": 1}, {"name": "M3", "qty": 2}],
    )
    csv_text = bom.to_csv(rows)
    assert "'=HYPERLINK" in csv_text
    assert ",M3,需采购,2\r\n" in csv_text


def test_to_spreadsheetml_has_workbook_and_rows():
    rows = bom.build_bom_rows([{"name": "外壳", "qty": 1}], [{"name": "M3", "qty": 4}])
    xml = bom.to_spreadsheetml(rows, title="演示")
    assert xml.startswith("<?xml")
    assert 'ss:Name="演示"' in xml
    assert "<Data ss:Type=\"Number\">4</Data>" in xml
    assert "需采购" in xml


def test_generate_bom_refuses_dirty_model():
    result = generate_bom_tool.generate_bom([{"name": "外壳", "qty": 1}], [], dirty=True)
    assert result["ok"] is False
    assert "重新渲染" in result["hint"]


def test_generate_bom_builds_rows():
    result = generate_bom_tool.generate_bom(
        [{"name": "外壳", "qty": 2}], [{"name": "M3 内六角圆柱头螺钉", "qty": 4}]
    )
    assert result["ok"] is True
    assert result["count"] == 2
    assert result["rows"][1]["name"] == "M3 内六角圆柱头螺钉"


def test_scad_render_injects_bom_module_and_captures_items(tmp_path):
    from kernels import scad

    source = 'module bom(name, qty=1) { echo(str("BOM_ITEM|", name, "|", qty)); }\nbom("M3", qty=2);\ncube(10);'
    assert scad._inject_bom_module(source) == source  # 已有 bom() 不重复注入

    plain = "cube(10);"
    injected = scad._inject_bom_module(plain)
    assert "module bom(" in injected

    from config import find_openscad

    executable = find_openscad()
    if executable is None:
        return  # 环境没有 OpenSCAD 时跳过真渲染
    result = scad.render(source, {}, with_images=False)
    assert result["bomItems"] == [{"name": "M3", "qty": 2}]
