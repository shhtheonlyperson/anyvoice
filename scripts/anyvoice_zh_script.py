"""Traditional/Simplified Chinese script detection + enrollment gates.

Single Python source of truth, sharing the marker-pair table with the TS web
app and the ComfyUI pack via data/zh-script-markers.json. Mirrors the logic in
lib/text-prep.ts (analyzeChineseScript + the two gate tiers) and replaces the
copies that used to live in build_voice_profile.py and the pack's textgate.py.
"""

from __future__ import annotations

import json
from pathlib import Path

_MARKERS_PATH = Path(__file__).resolve().parent.parent / "data" / "zh-script-markers.json"

# [traditional, simplified] pairs — the shared data-spec.
CHINESE_SCRIPT_MARKER_PAIRS: list[tuple[str, str]] = [
    (pair[0], pair[1]) for pair in json.loads(_MARKERS_PATH.read_text(encoding="utf-8"))["pairs"]
]
TRADITIONAL_MARKERS = {traditional for traditional, _ in CHINESE_SCRIPT_MARKER_PAIRS}
SIMPLIFIED_MARKERS = {simplified for _, simplified in CHINESE_SCRIPT_MARKER_PAIRS}


def has_cjk(text: str) -> bool:
    return any(0x4E00 <= ord(ch) <= 0x9FFF for ch in text)


def detect_chinese_script(text: str) -> str:
    """zh_hant | zh_hans | mixed_zh | zh_unknown | non_zh — port of analyzeChineseScript."""
    traditional = sum(1 for ch in text if ch in TRADITIONAL_MARKERS)
    simplified = sum(1 for ch in text if ch in SIMPLIFIED_MARKERS)
    if traditional and simplified:
        return "mixed_zh"
    if traditional:
        return "zh_hant"
    if simplified:
        return "zh_hans"
    return "zh_unknown" if has_cjk(text) else "non_zh"


def strict_traditional_chinese_script_errors(text: str) -> list[str]:
    """Enrollment-tier gate: only proven Traditional Chinese passes."""
    script = detect_chinese_script(text)
    if script == "zh_hant":
        return []
    if script in {"zh_hans", "mixed_zh"}:
        return ["invalid_chinese_script"]
    if script == "zh_unknown":
        return ["unproven_chinese_script"]
    return ["missing_chinese_script"]


def simplified_or_mixed_chinese_script_errors(text: str) -> list[str]:
    """Generation-tier gate: block only Simplified / mixed scripts."""
    script = detect_chinese_script(text)
    if script in {"zh_hans", "mixed_zh"}:
        return ["invalid_chinese_script"]
    return []


# Backwards-compatible alias for build_voice_profile.py's historical name.
strict_traditional_script_errors = strict_traditional_chinese_script_errors
