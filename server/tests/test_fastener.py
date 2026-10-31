from __future__ import annotations

from tools.lookup_fastener import lookup_fastener


def test_m3x8_returns_verified_dimensions():
    result = lookup_fastener("socket_head_cap", "M3x8")
    assert result["ok"] is True
    assert result["standard"] == "ISO 4762"
    spec = result["spec"]
    assert spec["size"] == "M3"
    assert spec["lengthMm"] == 8
    assert spec["threadPitchMm"] == 0.5
    assert spec["headDiameterMm"] == {"max": 5.68, "min": 5.32}
    assert spec["headHeightMm"] == {"max": 3.0, "min": 2.86}
    assert spec["hexSocketMm"]["nominal"] == 2.5
    assert spec["threadLengthMm"] == 8
    assert result["sources"]


def test_long_screw_uses_standard_thread_length():
    result = lookup_fastener("socket_head_cap", "M3x25")
    assert result["spec"]["threadLengthMm"] == 18


def test_unknown_size_and_spec_are_structured_errors():
    assert lookup_fastener("socket_head_cap", "M99x8")["ok"] is False
    assert lookup_fastener("socket_head_cap", "3mm")["ok"] is False
    assert lookup_fastener("bearings", "M3x8")["ok"] is False
