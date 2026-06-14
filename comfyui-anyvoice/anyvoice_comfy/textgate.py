"""Traditional-Chinese script detection and conversion.

Faithful port of the marker-based detector in lib/text-prep.ts
(CHINESE_SCRIPT_MARKER_PAIRS / analyzeChineseScript / the two gate tiers), plus
the OpenCC Simplified→Traditional(Taiwan, phrases) conversion the YouTube
enroll route applies before gating (opencc-js cn→twp ≙ OpenCC s2twp).
"""

from __future__ import annotations

import json

from .env import repo_root

# [traditional, simplified] pairs from the shared data-spec
# (data/zh-script-markers.json) — single source of truth across the TS app,
# the Python scripts (scripts/anyvoice_zh_script.py), and this pack.
CHINESE_SCRIPT_MARKER_PAIRS: list[tuple[str, str]] = [
    (pair[0], pair[1])
    for pair in json.loads(
        (repo_root() / "data" / "zh-script-markers.json").read_text(encoding="utf-8")
    )["pairs"]
]


def has_cjk(text: str) -> bool:
    return any(0x4E00 <= ord(ch) <= 0x9FFF for ch in text)


def detect_chinese_script(text: str) -> str:
    """zh_hant | zh_hans | mixed_zh | zh_unknown | non_zh — port of analyzeChineseScript."""
    traditional = sum(text.count(t) for t, _ in CHINESE_SCRIPT_MARKER_PAIRS)
    simplified = sum(text.count(s) for _, s in CHINESE_SCRIPT_MARKER_PAIRS)
    if traditional > 0 and simplified > 0:
        return "mixed_zh"
    if traditional > 0:
        return "zh_hant"
    if simplified > 0:
        return "zh_hans"
    return "zh_unknown" if has_cjk(text) else "non_zh"


def strict_traditional_chinese_script_errors(text: str) -> list[str]:
    """Enrollment-tier gate: only proven Traditional Chinese passes."""
    script = detect_chinese_script(text)
    if script == "zh_hant":
        return []
    if script in ("zh_hans", "mixed_zh"):
        return ["invalid_chinese_script"]
    if script == "zh_unknown":
        return ["unproven_chinese_script"]
    return ["missing_chinese_script"]


def simplified_or_mixed_chinese_script_errors(text: str) -> list[str]:
    """Generation-tier gate: block only Simplified / mixed scripts."""
    script = detect_chinese_script(text)
    if script in ("zh_hans", "mixed_zh"):
        return ["invalid_chinese_script"]
    return []


_s2twp_converter = None


def simplified_to_traditional(text: str) -> str:
    """Simplified → Traditional (Taiwan + phrases). Idempotent on zh-Hant text.

    Uses OpenCC s2twp, the Python equivalent of the web app's opencc-js
    cn→twp converter. Requires the `opencc` package (see requirements.txt:
    opencc-python-reimplemented).
    """
    if not text:
        return text
    global _s2twp_converter
    if _s2twp_converter is None:
        try:
            from opencc import OpenCC
        except ImportError as exc:
            raise RuntimeError(
                "OpenCC is required for Simplified→Traditional conversion. "
                "Install the pack requirements into the ComfyUI Python: "
                "pip install -r comfyui-anyvoice/requirements.txt"
            ) from exc
        _s2twp_converter = OpenCC("s2twp")
    return _s2twp_converter.convert(text)
