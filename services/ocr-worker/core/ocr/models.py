"""OCR 基础领域实体定义。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

BoundingBox = Tuple[float, float, float, float]


@dataclass
class TextFragment:
    """OCR 返回的一个文本片段。"""

    text: str
    bbox: Optional[BoundingBox] = None
    confidence: float = 0.0
    source: str = "image_ocr"
