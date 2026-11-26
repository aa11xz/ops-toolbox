"""OCR 引擎与运行时基础设施。"""

from .runtime import OCRRuntimeConfig, configure_ocr_runtime
from .model_config import OCRModelPaths, OCRModelUnavailableError

__all__ = [
    "OCRModelPaths",
    "OCRModelUnavailableError",
    "OCRRuntimeConfig",
    "configure_ocr_runtime",
]
