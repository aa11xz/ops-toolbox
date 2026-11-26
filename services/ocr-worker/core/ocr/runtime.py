"""OCR 运行时配置和 CPU 线程预算策略。"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from typing import Optional


THREAD_ENVIRONMENT_VARIABLES = (
    "FLAGS_cpu_math_library_num_threads",
    "OMP_NUM_THREADS",
    "MKL_NUM_THREADS",
)
CPU_THREAD_LIMIT = 16
GPU_THREAD_LIMIT = 4
FALLBACK_CPU_COUNT = 2
FALLBACK_CPU_THREAD_BUDGET = 4


def detect_logical_cpu_count() -> Optional[int]:
    """读取逻辑 CPU 数；无法读取时返回 None。"""

    try:
        count = os.cpu_count()
    except (OSError, NotImplementedError):
        return None
    if not isinstance(count, int) or count < 1:
        return None
    return count


def default_cpu_thread_budget(cpu_count: Optional[int]) -> int:
    """CPU 模式按逻辑 CPU 数的75%计算，安全上限为16。"""

    if not cpu_count or cpu_count < 1:
        return FALLBACK_CPU_THREAD_BUDGET
    count = cpu_count if cpu_count and cpu_count > 0 else FALLBACK_CPU_COUNT
    return min(CPU_THREAD_LIMIT, max(1, math.floor(count * 0.75)))


def default_gpu_thread_budget(cpu_count: Optional[int]) -> int:
    """GPU 模式使用较小的 CPU 预算，独立于 CPU 的75%策略。"""

    count = cpu_count if cpu_count and cpu_count > 0 else FALLBACK_CPU_COUNT
    return min(GPU_THREAD_LIMIT, max(1, math.floor(count * 0.25)))


@dataclass(frozen=True)
class OCRRuntimeConfig:
    """一次 OCR 运行时实际采用的设备和线程配置。"""

    requested_device: str
    actual_device: str
    logical_cpu_count: Optional[int]
    cpu_count_for_budget: int
    thread_budget: int
    configured_thread_count: Optional[int] = None
    fallback_reason: Optional[str] = None

    @property
    def is_gpu(self) -> bool:
        return self.actual_device.lower().startswith("gpu")

    @property
    def log_message(self) -> str:
        cpu_text = (
            str(self.logical_cpu_count)
            if self.logical_cpu_count is not None
            else "读取失败，回退4线程"
        )
        reason = "；回退原因=%s" % self.fallback_reason if self.fallback_reason else ""
        return (
            "OCR运行时：请求设备=%s，实际设备=%s，逻辑CPU=%s，线程预算=%d%s"
            % (
                self.requested_device,
                self.actual_device,
                cpu_text,
                self.thread_budget,
                reason,
            )
        )


def _read_configured_thread_count() -> tuple:
    raw = os.environ.get("LOCAL_FILE_ASSISTANT_OCR_THREADS", "").strip()
    if not raw:
        return None, None
    try:
        value = int(raw)
    except ValueError:
        return None, "明确线程配置不是整数"
    if value < 1:
        return None, "明确线程配置小于1"
    return value, None


def configure_ocr_runtime(
    requested_device: str = "auto",
    actual_device: str = "cpu",
) -> OCRRuntimeConfig:
    """在 OCR 引擎导入前设置底层线程环境变量。"""

    logical_cpu_count = detect_logical_cpu_count()
    cpu_count_for_budget = logical_cpu_count or FALLBACK_CPU_COUNT
    configured, config_reason = _read_configured_thread_count()
    is_gpu = actual_device.lower().startswith("gpu")
    automatic = (
        default_gpu_thread_budget(logical_cpu_count)
        if is_gpu
        else default_cpu_thread_budget(logical_cpu_count)
    )
    limit = GPU_THREAD_LIMIT if is_gpu else CPU_THREAD_LIMIT

    fallback_reasons = []
    if logical_cpu_count is None:
        fallback_reasons.append("CPU数量探测失败，使用保守基准2")
    if config_reason:
        fallback_reasons.append(config_reason)

    if configured is not None:
        thread_budget = min(limit, max(1, configured))
        if configured > limit:
            fallback_reasons.append("明确线程配置超过%s线程安全上限，已截断" % limit)
        config_value = configured
    else:
        thread_budget = automatic
        config_value = None

    if requested_device.lower().startswith("gpu") and not is_gpu:
        fallback_reasons.append("请求GPU但实际设备回退为CPU")

    os.environ["FLAGS_use_mkldnn"] = "0"
    os.environ["PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT"] = "0"
    os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"
    for variable in THREAD_ENVIRONMENT_VARIABLES:
        os.environ[variable] = str(thread_budget)

    return OCRRuntimeConfig(
        requested_device=requested_device,
        actual_device=actual_device,
        logical_cpu_count=logical_cpu_count,
        cpu_count_for_budget=cpu_count_for_budget,
        thread_budget=thread_budget,
        configured_thread_count=config_value,
        fallback_reason="；".join(fallback_reasons) or None,
    )
