"""使用条码解码和现有 PaddleOCR 引擎识别快递单号。"""

from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageOps

from core.ocr.engine import extract_text_rows, normalize_bbox


# 样图同时包含 13 位 EMS 和 14 位中通单号；兼容常见 12–14 位数字单号。
DEFAULT_NUMBER_PATTERN = r"(?<![A-Z0-9])(?:\d[\s\-‐‑–—]?){11,13}\d(?![A-Z0-9])"
OCR_CONFLICT_MIN_CONFIDENCE = 0.60
OCR_SUGGESTION_MIN_CONFIDENCE = 0.85
OCR_SUGGESTION_MIN_GAP = 0.20
ImagePoint = Tuple[float, float]
BarcodeQuad = Tuple[ImagePoint, ImagePoint, ImagePoint, ImagePoint]


STATUS_LABELS = {
    "matched": "条码与 OCR 一致",
    "barcode_only": "仅条码识别",
    "conflict": "条码与 OCR 冲突，待复核",
    "multiple_barcodes": "存在多个不同条码号码，待复核",
    "ocr_only_review": "仅 OCR 识别，待复核",
    "multiple_ocr_candidates": "存在多个 OCR 候选，待复核",
    "not_found": "未识别",
    "processing_error": "处理失败",
}


@dataclass(frozen=True)
class OCRCandidate:
    value: str
    confidence: Optional[float]
    bbox: Optional[Tuple[float, float, float, float]]

    def display(self) -> str:
        if self.confidence is None:
            return self.value
        return "%s (%.3f)" % (self.value, self.confidence)


@dataclass(frozen=True)
class _NumericFragmentGroup:
    value: str
    confidence: Optional[float]
    bbox: Tuple[float, float, float, float]
    vertical: bool


@dataclass(frozen=True)
class BarcodeCandidate:
    value: str
    format: str
    position: Optional[BarcodeQuad]


@dataclass(frozen=True)
class RecognitionResult:
    image_path: Path
    barcode_values: Tuple[str, ...]
    barcode_formats: Tuple[str, ...]
    ocr_candidates: Tuple[OCRCandidate, ...]
    accepted_number: Optional[str]
    suggested_number: Optional[str]
    status: str
    detail: str

    @property
    def status_label(self) -> str:
        return STATUS_LABELS.get(self.status, self.status)

    def to_csv_row(self) -> Dict[str, str]:
        return {
            "图片": self.image_path.name,
            "条码号码": " | ".join(self.barcode_values),
            "OCR候选": " | ".join(candidate.display() for candidate in self.ocr_candidates),
            "自动采用号码": self.accepted_number or "",
            "OCR建议号码": self.suggested_number or "",
            "条码制式": " | ".join(self.barcode_formats),
            "状态": self.status_label,
            "说明": self.detail,
        }


def _normalize_number(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).upper()
    return "".join(character for character in normalized if character.isalnum())


def _point(position: Any, name: str) -> Optional[ImagePoint]:
    value = getattr(position, name, None)
    if value is None:
        return None
    try:
        return float(value.x), float(value.y)
    except (AttributeError, TypeError, ValueError):
        return None


def _barcode_position(barcode: Any) -> Optional[BarcodeQuad]:
    position = getattr(barcode, "position", None)
    if position is None:
        return None
    points = (
        _point(position, "top_left"),
        _point(position, "top_right"),
        _point(position, "bottom_left"),
        _point(position, "bottom_right"),
    )
    if any(point is None for point in points):
        return None
    return points  # type: ignore[return-value]


def _extract_matches(text: str, pattern: re.Pattern[str]) -> List[str]:
    normalized = unicodedata.normalize("NFKC", text).upper()
    matches = []
    for match in pattern.finditer(normalized):
        value = _normalize_number(match.group(0))
        if 8 <= len(value) <= 30:
            matches.append(value)
    return matches


def _ocr_candidates(
    rows: Sequence[Tuple[str, Any, Any]],
    pattern: re.Pattern[str],
) -> Tuple[OCRCandidate, ...]:
    candidates: Dict[str, OCRCandidate] = {}
    for text, raw_box, raw_score in rows:
        box = normalize_bbox(raw_box)
        try:
            score = float(raw_score)
            if not math.isfinite(score):
                score = None
        except (TypeError, ValueError):
            score = None

        for value in _extract_matches(str(text), pattern):
            current = candidates.get(value)
            if current is None or (
                score is not None
                and (current.confidence is None or score > current.confidence)
            ):
                candidates[value] = OCRCandidate(value, score, box)

    fragment_groups = _numeric_fragment_groups(rows)
    for group in fragment_groups:
        if not (12 <= len(group.value) <= 14) or _looks_like_timestamp(group.value):
            continue
        current = candidates.get(group.value)
        if current is None or (
            group.confidence is not None
            and (current.confidence is None or group.confidence > current.confidence)
        ):
            candidates[group.value] = OCRCandidate(
                group.value, group.confidence, group.bbox
            )

    # 多个 OCR 框有时把号码首尾拆开，完整串与被截短的片段便会同时出现。
    # 仅当短串的框与拼出的完整号码框重叠时才去掉短串，避免误删另一个面单的号码。
    partial_values = set()
    for candidate in candidates.values():
        if candidate.bbox is None:
            continue
        for group in fragment_groups:
            if (
                len(group.value) > len(candidate.value)
                and len(group.value) - len(candidate.value) <= 2
                and candidate.value in group.value
                and _bbox_overlap_ratio(candidate.bbox, group.bbox) >= 0.55
            ):
                partial_values.add(candidate.value)
                break
    for value in partial_values:
        candidates.pop(value, None)

    for value in list(candidates):
        if _looks_like_timestamp(value):
            candidates.pop(value, None)

    return tuple(
        sorted(
            candidates.values(),
            key=lambda candidate: (
                candidate.confidence is not None,
                candidate.confidence or 0.0,
                candidate.value,
            ),
            reverse=True,
        )
    )


def _looks_like_timestamp(value: str) -> bool:
    """剔除 OCR 常见的 YYYYMMDDHHMMSS 打印时间，不将其当作单号。"""

    if len(value) != 14 or not value.startswith(("19", "20")):
        return False
    try:
        datetime.strptime(value, "%Y%m%d%H%M%S")
        return True
    except ValueError:
        return False


def _bbox_overlap_ratio(
    first: Tuple[float, float, float, float],
    second: Tuple[float, float, float, float],
) -> float:
    x0 = max(first[0], second[0])
    y0 = max(first[1], second[1])
    x1 = min(first[2], second[2])
    y1 = min(first[3], second[3])
    intersection = max(0.0, x1 - x0) * max(0.0, y1 - y0)
    first_area = max(0.0, first[2] - first[0]) * max(0.0, first[3] - first[1])
    second_area = max(0.0, second[2] - second[0]) * max(0.0, second[3] - second[1])
    smaller_area = min(first_area, second_area)
    return intersection / smaller_area if smaller_area else 0.0


def _numeric_fragment_groups(
    rows: Sequence[Tuple[str, Any, Any]],
) -> List[_NumericFragmentGroup]:
    """将同一基线且紧邻的纯数字 OCR 框组合，恢复被检测器拆开的号码。"""

    fragments = []
    for text, raw_box, raw_score in rows:
        normalized_text = unicodedata.normalize("NFKC", str(text)).strip()
        if not normalized_text or not re.fullmatch(r"[\d\s\-‐‑–—]+", normalized_text):
            continue
        digits = "".join(character for character in normalized_text if character.isdigit())
        box = normalize_bbox(raw_box)
        if not digits or len(digits) > 14 or box is None:
            continue
        try:
            score = float(raw_score)
            if not math.isfinite(score):
                score = None
        except (TypeError, ValueError):
            score = None
        width = box[2] - box[0]
        height = box[3] - box[1]
        # 单个数字框经常略高于宽；只有明显窄长的框才视为竖排。
        vertical = height > width * 1.5
        fragments.append((digits, score, box, vertical))

    parents = list(range(len(fragments)))

    def find(index: int) -> int:
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    for first_index, first in enumerate(fragments):
        for second_index in range(first_index + 1, len(fragments)):
            second = fragments[second_index]
            if first[3] != second[3]:
                continue
            if first[3]:
                first_cross = (first[2][0], first[2][2])
                second_cross = (second[2][0], second[2][2])
                first_main = (first[2][1], first[2][3])
                second_main = (second[2][1], second[2][3])
            else:
                first_cross = (first[2][1], first[2][3])
                second_cross = (second[2][1], second[2][3])
                first_main = (first[2][0], first[2][2])
                second_main = (second[2][0], second[2][2])

            cross_overlap = max(
                0.0,
                min(first_cross[1], second_cross[1])
                - max(first_cross[0], second_cross[0]),
            )
            min_cross_size = min(
                first_cross[1] - first_cross[0],
                second_cross[1] - second_cross[0],
            )
            if min_cross_size <= 0 or cross_overlap / min_cross_size < 0.35:
                continue

            main_overlap = max(
                0.0,
                min(first_main[1], second_main[1])
                - max(first_main[0], second_main[0]),
            )
            min_main_size = min(
                first_main[1] - first_main[0],
                second_main[1] - second_main[0],
            )
            # 两个 OCR 框在数字方向明显重叠时，通常是重复识别，不应把字符再拼一次。
            if min_main_size > 0 and main_overlap / min_main_size > 0.20:
                continue

            gap = max(
                0.0,
                second_main[0] - first_main[1],
                first_main[0] - second_main[1],
            )
            if gap > max(10.0, 0.65 * min_cross_size):
                continue

            first_root, second_root = find(first_index), find(second_index)
            if first_root != second_root:
                parents[second_root] = first_root

    grouped: Dict[int, List[Tuple[str, Optional[float], Tuple[float, float, float, float], bool]]] = {}
    for index, fragment in enumerate(fragments):
        grouped.setdefault(find(index), []).append(fragment)

    result = []
    for group in grouped.values():
        vertical = group[0][3]
        dropped = set()
        for first_index, first in enumerate(group):
            for second_index in range(first_index + 1, len(group)):
                second = group[second_index]
                first_main = (first[2][1], first[2][3]) if vertical else (first[2][0], first[2][2])
                second_main = (second[2][1], second[2][3]) if vertical else (second[2][0], second[2][2])
                overlap = max(
                    0.0,
                    min(first_main[1], second_main[1])
                    - max(first_main[0], second_main[0]),
                )
                smaller_width = min(
                    first_main[1] - first_main[0],
                    second_main[1] - second_main[0],
                )
                if smaller_width > 0 and overlap / smaller_width > 0.20:
                    # 重叠框通常是单个数字被整串识别器重复读到，优先保留信息更完整的框。
                    if len(first[0]) < len(second[0]):
                        dropped.add(first_index)
                    elif len(second[0]) < len(first[0]):
                        dropped.add(second_index)
                    elif first[1] is not None and second[1] is not None:
                        dropped.add(first_index if first[1] < second[1] else second_index)
        group = [fragment for index, fragment in enumerate(group) if index not in dropped]
        if not group:
            continue
        vertical = group[0][3]
        group.sort(key=lambda fragment: fragment[2][1] if vertical else fragment[2][0])
        value = "".join(fragment[0] for fragment in group)
        if len(value) > 14:
            continue
        scores = [fragment[1] for fragment in group if fragment[1] is not None]
        confidence = min(scores) if scores else None
        bbox = (
            min(fragment[2][0] for fragment in group),
            min(fragment[2][1] for fragment in group),
            max(fragment[2][2] for fragment in group),
            max(fragment[2][3] for fragment in group),
        )
        result.append(_NumericFragmentGroup(value, confidence, bbox, vertical))
    return result


def _is_below_barcode(
    barcode: BarcodeCandidate,
    candidate: OCRCandidate,
) -> bool:
    """判断 OCR 文本是否位于条码的可读数字行附近。"""

    if barcode.position is None or candidate.bbox is None:
        return False

    top_left, top_right, bottom_left, bottom_right = barcode.position
    axis_x = top_right[0] - top_left[0]
    axis_y = top_right[1] - top_left[1]
    width = math.hypot(axis_x, axis_y)
    down_x = ((bottom_left[0] + bottom_right[0]) - (top_left[0] + top_right[0])) / 2
    down_y = ((bottom_left[1] + bottom_right[1]) - (top_left[1] + top_right[1])) / 2
    height = math.hypot(down_x, down_y)
    if width <= 1.0 or height <= 1.0:
        return False

    axis_x /= width
    axis_y /= width
    down_x /= height
    down_y /= height
    barcode_center = (
        (top_left[0] + top_right[0] + bottom_left[0] + bottom_right[0]) / 4,
        (top_left[1] + top_right[1] + bottom_left[1] + bottom_right[1]) / 4,
    )
    x0, y0, x1, y1 = candidate.bbox
    text_center = ((x0 + x1) / 2, (y0 + y1) / 2)
    delta_x = text_center[0] - barcode_center[0]
    delta_y = text_center[1] - barcode_center[1]
    along_barcode = delta_x * axis_x + delta_y * axis_y
    below_barcode = delta_x * down_x + delta_y * down_y
    return (
        abs(along_barcode) <= width * 0.8
        and height * 0.25 <= below_barcode <= height * 2.8
    )


class WaybillRecognizer:
    """复用项目 OCR 引擎，并与 ZXing-C++ 条码解码结果交叉核对。"""

    def __init__(self, ocr_engine: Any, number_pattern: str = DEFAULT_NUMBER_PATTERN):
        try:
            import zxingcpp
        except ImportError as exc:
            raise RuntimeError(
                "缺少条码解码依赖。请在当前 Python 环境运行："
                "python -m pip install -r tracking_number/requirements.txt"
            ) from exc

        try:
            self._number_pattern = re.compile(number_pattern, re.IGNORECASE)
        except re.error as exc:
            raise ValueError("快递单号正则表达式无效：%s" % exc) from exc
        self._ocr_engine = ocr_engine
        self._barcode_decoder = zxingcpp

    def recognize(self, image_path: Path) -> RecognitionResult:
        image_path = Path(image_path)
        with Image.open(image_path) as source:
            image = source.convert("RGB")
            barcodes = self._decode_barcodes(image)

        ocr_results = self._ocr_engine.predict(str(image_path))
        ocr_rows: List[Tuple[str, Any, Any]] = []
        for result in list(ocr_results) if ocr_results is not None else []:
            ocr_rows.extend(extract_text_rows(result))
        candidates = _ocr_candidates(ocr_rows, self._number_pattern)

        # 全图 OCR 把号码拆成若干相邻数字框，或产生多个号码候选时，
        # 沿数字行框出窄区域再识别一次，减少地址和日期等其他文本的干扰。
        if not barcodes and (not candidates or len(candidates) > 1):
            targeted_candidates = self._recognize_numeric_line_crops(image, ocr_rows)
            if targeted_candidates:
                candidates = targeted_candidates

        # 全图解码失败时，OCR 数字行提供位置线索，再单独扫描其上方的条码区域。
        if not barcodes:
            for candidate in candidates:
                crop = self._crop_above_number(image, candidate)
                if crop is None:
                    continue
                cropped_image, offset_x, offset_y = crop
                barcodes.extend(
                    self._decode_barcodes(
                        cropped_image,
                        offset_x=offset_x,
                        offset_y=offset_y,
                    )
                )
                if barcodes:
                    break

        return self._combine(image_path, barcodes, candidates)

    def _recognize_numeric_line_crops(
        self,
        image: Image.Image,
        rows: Sequence[Tuple[str, Any, Any]],
    ) -> Tuple[OCRCandidate, ...]:
        groups = [
            group
            for group in _numeric_fragment_groups(rows)
            if 6 <= len(group.value) <= 14
        ]
        groups.sort(
            key=lambda group: (
                len(group.value),
                group.confidence if group.confidence is not None else 0.0,
            ),
            reverse=True,
        )
        if not groups:
            return ()

        import numpy as np

        targeted_rows: List[Tuple[str, Any, Any]] = []
        attempted = 0
        for group in groups:
            x0, y0, x1, y1 = group.bbox
            width = max(1.0, x1 - x0)
            height = max(1.0, y1 - y0)
            if group.vertical:
                pad_x = max(12.0, width * 0.5)
                pad_y = max(48.0, width * 3.0)
                crop_box = (
                    max(0, int(x0 - pad_x)),
                    max(0, int(y0 - pad_y)),
                    min(image.width, int(x1 + pad_x)),
                    min(image.height, int(y1 + pad_y)),
                )
            else:
                pad_left = max(24.0, height * 0.75)
                pad_right = max(60.0, height * 3.5)
                pad_y = max(10.0, height * 0.5)
                crop_box = (
                    max(0, int(x0 - pad_left)),
                    max(0, int(y0 - pad_y)),
                    min(image.width, int(x1 + pad_right)),
                    min(image.height, int(y1 + pad_y)),
                )
            crop = image.crop(crop_box)
            if group.vertical:
                crop = crop.rotate(90, expand=True)

            # PaddleOCR 3.x 接受 OpenCV 格式的 BGR 数组，可在内存中直接复识。
            bgr = np.asarray(crop.convert("RGB"))[:, :, ::-1].copy()
            try:
                crop_results = self._ocr_engine.predict(bgr)
            except Exception:
                # 局部增强是兜底；单次局部失败时保留全图 OCR 结果继续处理。
                attempted += 1
                if attempted >= 3:
                    break
                continue
            for result in list(crop_results) if crop_results is not None else []:
                targeted_rows.extend(extract_text_rows(result))
            attempted += 1
            if attempted >= 3:
                break

        return _ocr_candidates(targeted_rows, self._number_pattern)

    def _decode_barcodes(
        self,
        image: Image.Image,
        offset_x: int = 0,
        offset_y: int = 0,
    ) -> List[BarcodeCandidate]:
        decoded = self._barcode_decoder.read_barcodes(image)
        candidates: List[BarcodeCandidate] = []
        for barcode in decoded:
            if not getattr(barcode, "valid", True):
                continue
            raw_value = str(getattr(barcode, "text", "") or "")
            position = _barcode_position(barcode)
            if position is not None and (offset_x or offset_y):
                position = tuple(
                    (x + offset_x, y + offset_y) for x, y in position
                )  # type: ignore[assignment]
            for value in _extract_matches(raw_value, self._number_pattern):
                candidates.append(
                    BarcodeCandidate(
                        value=value,
                        format=str(getattr(barcode, "format", "")),
                        position=position,
                    )
                )
        return candidates

    @staticmethod
    def _crop_above_number(
        image: Image.Image,
        candidate: OCRCandidate,
    ) -> Optional[Tuple[Image.Image, int, int]]:
        if candidate.bbox is None:
            return None

        image_width, image_height = image.size
        x0, y0, x1, _y1 = candidate.bbox
        text_width = max(1.0, x1 - x0)
        text_height = max(1.0, candidate.bbox[3] - candidate.bbox[1])
        left = max(0, int(x0 - text_width * 0.35))
        right = min(image_width, int(x1 + text_width * 0.35))
        top = max(0, int(y0 - max(text_height * 6.0, 80.0)))
        bottom = min(image_height, int(y0 - max(text_height * 0.15, 6.0)))
        if right - left < 100 or bottom - top < 40:
            return None

        crop = ImageOps.autocontrast(image.crop((left, top, right, bottom)).convert("L"))
        return crop, left, top

    @staticmethod
    def _combine(
        image_path: Path,
        barcodes: Sequence[BarcodeCandidate],
        ocr_candidates: Sequence[OCRCandidate],
    ) -> RecognitionResult:
        barcode_values = tuple(sorted({barcode.value for barcode in barcodes}))
        barcode_formats = tuple(sorted({barcode.format for barcode in barcodes if barcode.format}))
        ocr_values = {candidate.value for candidate in ocr_candidates}

        if len(barcode_values) > 1:
            return RecognitionResult(
                image_path,
                barcode_values,
                barcode_formats,
                tuple(ocr_candidates),
                None,
                None,
                "multiple_barcodes",
                "图片中解出了多个不同号码，暂不自动选择。",
            )

        if len(barcode_values) == 1:
            number = barcode_values[0]
            if number in ocr_values:
                return RecognitionResult(
                    image_path,
                    barcode_values,
                    barcode_formats,
                    tuple(ocr_candidates),
                    number,
                    number,
                    "matched",
                    "条码号码与 OCR 候选一致。",
                )

            relevant_ocr = [
                candidate
                for candidate in ocr_candidates
                if (
                    candidate.confidence is None
                    or candidate.confidence >= OCR_CONFLICT_MIN_CONFIDENCE
                )
                and any(_is_below_barcode(barcode, candidate) for barcode in barcodes)
            ]
            has_positions = any(barcode.position is not None for barcode in barcodes)
            confident_ocr = [
                candidate
                for candidate in ocr_candidates
                if (
                    candidate.confidence is None
                    or candidate.confidence >= OCR_CONFLICT_MIN_CONFIDENCE
                )
            ]
            if relevant_ocr or (not has_positions and confident_ocr):
                return RecognitionResult(
                    image_path,
                    barcode_values,
                    barcode_formats,
                    tuple(ocr_candidates),
                    None,
                    number,
                    "conflict",
                    "条码号码与号码区域的 OCR 候选不一致。",
                )

            return RecognitionResult(
                image_path,
                barcode_values,
                barcode_formats,
                tuple(ocr_candidates),
                number,
                number,
                "barcode_only",
                "条码已解码，但 OCR 未找到对应号码。",
            )

        if len(ocr_candidates) == 1:
            candidate = ocr_candidates[0]
            return RecognitionResult(
                image_path,
                (),
                (),
                tuple(ocr_candidates),
                None,
                candidate.value,
                "ocr_only_review",
                "只有 OCR 结果，需人工核对后采用。",
            )

        if len(ocr_candidates) > 1:
            best = ocr_candidates[0]
            second = ocr_candidates[1]
            if (
                best.confidence is not None
                and best.confidence >= OCR_SUGGESTION_MIN_CONFIDENCE
                and second.confidence is not None
                and best.confidence - second.confidence >= OCR_SUGGESTION_MIN_GAP
            ):
                return RecognitionResult(
                    image_path,
                    (),
                    (),
                    tuple(ocr_candidates),
                    None,
                    best.value,
                    "ocr_only_review",
                    "最高置信度 OCR 候选明显高于其他候选，但仍需人工核对。",
                )
            return RecognitionResult(
                image_path,
                (),
                (),
                tuple(ocr_candidates),
                None,
                None,
                "multiple_ocr_candidates",
                "OCR 找到多个号码候选，需人工选择。",
            )

        return RecognitionResult(
            image_path,
            (),
            (),
            (),
            None,
            None,
            "not_found",
            "条码和 OCR 都未找到符合当前号码规则的结果。",
        )
