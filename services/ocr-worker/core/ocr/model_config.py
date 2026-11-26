"""OCR local detection/recognition model paths and integrity checks."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[2]


MODEL_ROOT_ENVIRONMENT_VARIABLE = "LOCAL_FILE_ASSISTANT_OCR_MODEL_DIR"
DETECTION_MODEL_ENVIRONMENT_VARIABLE = "LOCAL_FILE_ASSISTANT_OCR_DET_MODEL_DIR"
RECOGNITION_MODEL_ENVIRONMENT_VARIABLE = "LOCAL_FILE_ASSISTANT_OCR_REC_MODEL_DIR"
DEFAULT_MODEL_ROOT = BASE_DIR / "resources" / "models"
DEFAULT_DETECTION_MODEL_NAME = "PP-OCRv5_server_det"
DEFAULT_RECOGNITION_MODEL_NAME = "PP-OCRv5_server_rec"
MODEL_WEIGHT_SUFFIXES = (".pdiparams", ".pdmodel", ".onnx", ".bin")


class OCRModelUnavailableError(RuntimeError):
    """A core local OCR model is missing or its directory is empty."""


@dataclass(frozen=True)
class OCRModelPaths:
    """Detection and recognition directories used by one OCR engine."""

    detection: Path
    recognition: Path

    @property
    def display_message(self) -> str:
        return "检测模型=%s；识别模型=%s" % (self.detection, self.recognition)


def _resolve_configured_path(raw: str) -> Path:
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = BASE_DIR / path
    return path.resolve()


def _model_root() -> Path:
    raw = os.environ.get(MODEL_ROOT_ENVIRONMENT_VARIABLE, "").strip()
    if raw:
        return _resolve_configured_path(raw)
    return DEFAULT_MODEL_ROOT


def resolve_ocr_model_paths() -> OCRModelPaths:
    """Resolve explicit model paths without reading a developer user cache."""

    root = _model_root()
    detection_raw = os.environ.get(DETECTION_MODEL_ENVIRONMENT_VARIABLE, "").strip()
    recognition_raw = os.environ.get(
        RECOGNITION_MODEL_ENVIRONMENT_VARIABLE, ""
    ).strip()
    detection = (
        _resolve_configured_path(detection_raw)
        if detection_raw
        else root / DEFAULT_DETECTION_MODEL_NAME
    )
    recognition = (
        _resolve_configured_path(recognition_raw)
        if recognition_raw
        else root / DEFAULT_RECOGNITION_MODEL_NAME
    )
    return OCRModelPaths(detection=detection, recognition=recognition)


def _contains_model_weights(path: Path) -> bool:
    if not path.is_dir():
        return False
    try:
        return any(
            child.is_file() and child.suffix.lower() in MODEL_WEIGHT_SUFFIXES
            for child in path.rglob("*")
        )
    except OSError:
        return False


def validate_ocr_model_paths(model_paths: OCRModelPaths) -> None:
    """Fail fast unless both model directories exist and contain files."""

    invalid = []
    for label, path in (
        ("文本检测模型", model_paths.detection),
        ("文本识别模型", model_paths.recognition),
    ):
        if not path.is_dir():
            invalid.append("%s目录不存在：%s" % (label, path))
        elif not _contains_model_weights(path):
            invalid.append("%s目录为空或缺少模型权重文件：%s" % (label, path))

    if invalid:
        raise OCRModelUnavailableError(
            "OCR 本地模型不可用；%s。请准备完整的检测/识别模型，或通过 "
            "%s、%s 指定目录。当前配置：%s"
            % (
                "；".join(invalid),
                DETECTION_MODEL_ENVIRONMENT_VARIABLE,
                RECOGNITION_MODEL_ENVIRONMENT_VARIABLE,
                model_paths.display_message,
            )
        )


__all__ = [
    "DEFAULT_DETECTION_MODEL_NAME",
    "DEFAULT_MODEL_ROOT",
    "DEFAULT_RECOGNITION_MODEL_NAME",
    "DETECTION_MODEL_ENVIRONMENT_VARIABLE",
    "OCRModelPaths",
    "OCRModelUnavailableError",
    "RECOGNITION_MODEL_ENVIRONMENT_VARIABLE",
    "resolve_ocr_model_paths",
    "validate_ocr_model_paths",
]
