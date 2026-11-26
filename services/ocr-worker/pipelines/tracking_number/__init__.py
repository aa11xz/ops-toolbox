"""快递单号双链路识别功能。"""

from .recognizer import (
    DEFAULT_NUMBER_PATTERN,
    RecognitionResult,
    WaybillRecognizer,
)

__all__ = [
    "DEFAULT_NUMBER_PATTERN",
    "RecognitionResult",
    "WaybillRecognizer",
]
