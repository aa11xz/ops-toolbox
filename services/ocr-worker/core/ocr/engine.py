"""OCR 输入层：读取图片并将 PaddleOCR 结果转换为统一文本实体。"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from core.ocr.models import BoundingBox
from core.ocr.models import TextFragment

from core.ocr.runtime import (
    configure_ocr_runtime,
    default_cpu_thread_budget,
)
from core.ocr.model_config import (
    resolve_ocr_model_paths,
    validate_ocr_model_paths,
)


# 兼容旧测试和排障调用；不再在模块导入时计算或设置环境变量。
def _default_cpu_thread_budget(cpu_count: Optional[int]) -> int:
    return default_cpu_thread_budget(cpu_count)


def _configure_cpu_thread_budget() -> int:
    return configure_ocr_runtime().thread_budget


OCR_CPU_THREAD_BUDGET = None


IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".bmp", ".webp"}


def find_images(image_dir: Path) -> List[Path]:
    """递归查找图片文件。"""

    if not image_dir.is_dir():
        return []
    return sorted(
        path
        for path in image_dir.rglob("*")
        if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
    )


def choose_device(requested: str) -> str:
    """根据当前 Paddle 安装选择 CPU 或 GPU。"""

    import paddle

    normalized = requested.lower()
    if normalized == "auto":
        if paddle.device.is_compiled_with_cuda():
            try:
                if paddle.device.cuda.device_count() > 0:
                    return "gpu:0"
            except Exception:
                pass
        return "cpu"

    if normalized.startswith("gpu") and not paddle.device.is_compiled_with_cuda():
        print(
            "[WARN] 当前 pyenv 中的 PaddlePaddle 是 CPU 版本，无法使用 GPU，改用 cpu。",
            file=sys.stderr,
        )
        return "cpu"
    return requested


def create_ocr_engine(device: str) -> Any:
    """创建 PaddleOCR 3.x 引擎。"""

    # 兼容绕过 OCRProcessingService 的直接调用；正常业务已在 Service 中配置。
    configure_ocr_runtime(actual_device=device)
    model_paths = resolve_ocr_model_paths()
    validate_ocr_model_paths(model_paths)

    try:
        from paddleocr import PaddleOCR
    except ImportError as exc:
        raise RuntimeError("当前环境未安装 PaddleOCR，请先在 pyenv 中安装。") from exc

    try:
        return PaddleOCR(
            lang="ch",
            device=device,
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            text_detection_model_dir=str(model_paths.detection),
            text_recognition_model_dir=str(model_paths.recognition),
        )
    except Exception as exc:
        # PaddleOCR 会把底层 DependencyError 包装成通用 RuntimeError。
        # 保留 cause，便于 EXE 环境继续定位具体缺失项，而不是只看到“依赖错误”。
        cause = getattr(exc, "__cause__", None)
        if cause is not None and str(cause) and str(cause) not in str(exc):
            raise RuntimeError(f"{exc}；底层依赖原因：{cause}") from exc
        raise


def _to_list(value: Any) -> Any:
    if value is None:
        return None
    if hasattr(value, "tolist"):
        return value.tolist()
    return value


def result_to_mapping(result: Any) -> Dict[str, Any]:
    """兼容 PaddleOCR 3.x 的 Result 对象和字典结果。"""

    if isinstance(result, dict):
        return result

    payload = getattr(result, "json", None)
    if callable(payload):
        payload = payload()
    if isinstance(payload, str):
        try:
            parsed = json.loads(payload)
            if isinstance(parsed, dict):
                return parsed
        except (TypeError, ValueError):
            pass
    if isinstance(payload, dict):
        return payload

    mapping: Dict[str, Any] = {}
    for key in (
        "rec_texts",
        "rec_scores",
        "rec_boxes",
        "rec_polys",
        "dt_polys",
        "text",
        "score",
        "boxes",
    ):
        try:
            value = result[key]
        except (KeyError, IndexError, TypeError):
            value = getattr(result, key, None)
        if value is not None:
            mapping[key] = _to_list(value)
    return mapping


def _first_value(mapping: Dict[str, Any], keys: Sequence[str]) -> Any:
    for key in keys:
        if key in mapping and mapping[key] is not None:
            return mapping[key]
    return []


def extract_text_rows(result: Any) -> List[Tuple[str, Any, Any]]:
    """提取 OCR 文本、坐标和置信度。"""

    mapping = result_to_mapping(result)
    texts = _first_value(mapping, ("rec_texts", "text"))
    scores = _first_value(mapping, ("rec_scores", "score"))
    boxes = _first_value(mapping, ("rec_boxes", "rec_polys", "dt_polys", "boxes"))

    if isinstance(texts, str):
        texts = [texts]
    if not isinstance(texts, (list, tuple)):
        return []

    rows: List[Tuple[str, Any, Any]] = []
    for index, text in enumerate(texts):
        score = scores[index] if index < len(scores) else None
        box = boxes[index] if index < len(boxes) else None
        rows.append((str(text), _to_list(box), _to_list(score)))
    return rows


def normalize_bbox(box: Any) -> Optional[BoundingBox]:
    """兼容四点多边形和四值矩形坐标。"""

    if not isinstance(box, (list, tuple)):
        return None
    if len(box) == 4 and all(isinstance(value, (int, float)) for value in box):
        return tuple(float(value) for value in box)  # type: ignore[return-value]

    points = [point for point in box if isinstance(point, (list, tuple)) and len(point) >= 2]
    if not points:
        return None
    xs = [float(point[0]) for point in points]
    ys = [float(point[1]) for point in points]
    return min(xs), min(ys), max(xs), max(ys)


def rows_to_fragments(rows: Sequence[Tuple[str, Any, Any]]) -> List[TextFragment]:
    """将 OCR 原始结果转换为业务层统一实体。"""

    fragments: List[TextFragment] = []
    for text, box, score in rows:
        try:
            confidence = float(score)
        except (TypeError, ValueError):
            confidence = 0.0
        fragments.append(
            TextFragment(
                text=str(text),
                bbox=normalize_bbox(box),
                confidence=confidence,
            )
        )
    return fragments
