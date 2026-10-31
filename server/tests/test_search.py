from __future__ import annotations

import search as search_module


def test_fastener_results_match_size_token():
    results = search_module.fastener_results("M3 沉头螺丝")
    m3 = [item for item in results if item["meta"]["size"] == "M3"]
    assert m3, "M3 规格必须命中标准件库"
    item = m3[0]
    assert item["kind"] == "fastener"
    assert item["source"] == "fasteners"
    assert item["id"].startswith("socket_head_cap:M3")
    assert item["meta"]["threadPitchMm"] == 0.5


def test_fastener_results_bare_size_token_case_insensitive():
    for query in ("M3", "m3"):
        results = search_module.fastener_results(query)
        assert any(item["meta"]["size"] == "M3" for item in results), query


def test_fastener_results_size_token_beats_generic_keyword():
    results = search_module.fastener_results("M4 螺丝")
    sizes = {item["meta"]["size"] for item in results}
    assert sizes == {"M4"}, "写了型号就必须只命中该尺寸"


def test_fastener_results_generic_keyword_hits_all_sizes():
    results = search_module.fastener_results("标准件")
    sizes = {item["meta"]["size"] for item in results}
    assert {"M2", "M3", "M4", "M5", "M6", "M8"} <= sizes


def test_fastener_results_no_match_returns_empty():
    assert search_module.fastener_results("phone stand") == []


def test_search_models_unknown_source_reports_error():
    payload = search_module.search_models("cube", sources=["nope"])
    report = payload["sources"][0]
    assert report["ok"] is False
    assert "未知来源" in report["error"]


def test_search_models_unconfigured_external_source_returns_notice():
    payload = search_module.search_models("cube", sources=["printables"])
    notices = [item for item in payload["results"] if item["kind"] == "notice"]
    assert notices, "未配置令牌时必须返回结构化 notice，而不是假装搜索过"
    assert "KERF_PRINTABLES_TOKEN" in notices[0]["meta"]["hint"]


def test_history_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setattr(search_module, "HISTORY_DIR", tmp_path)
    (tmp_path / "demo.scad").write_text("cube(5); // 演示", encoding="utf-8")
    results = search_module.history_results("demo")
    assert len(results) == 1
    assert results[0]["kind"] == "history"
    assert results[0]["title"] == "demo"

    fetched = search_module.fetch_model("history", "demo.scad")
    assert fetched["ok"] is True
    assert fetched["kind"] == "history"
    assert "cube(5)" in fetched["text"]


def test_history_results_ignores_other_extensions(tmp_path, monkeypatch):
    monkeypatch.setattr(search_module, "HISTORY_DIR", tmp_path)
    (tmp_path / "model.stl").write_text("binary", encoding="utf-8")
    assert search_module.history_results("model") == []


def test_fetch_model_refuses_fastener():
    result = search_module.fetch_model("fasteners", "socket_head_cap:M3")
    assert result["ok"] is False
    assert "bom()" in result["error"]


def test_fetch_model_refuses_unknown_source():
    result = search_module.fetch_model("grabcad", "123")
    assert result["ok"] is False
    assert "未知来源" in result["error"]


def test_fetch_model_refuses_history_escape(tmp_path, monkeypatch):
    monkeypatch.setattr(search_module, "HISTORY_DIR", tmp_path)
    result = search_module.fetch_model("history", "../secrets.scad")
    assert result["ok"] is False
    assert result["stage"] == "fetch"
