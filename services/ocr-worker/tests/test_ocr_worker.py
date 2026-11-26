"""Phase 2 OCR worker unit tests (stdlib unittest)."""

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.ocr.model_config import (
    OCRModelPaths,
    OCRModelUnavailableError,
    validate_ocr_model_paths,
)
from core.ocr.runtime import (
    configure_ocr_runtime,
    default_cpu_thread_budget,
    default_gpu_thread_budget,
)
from pipelines.tracking_number.recognizer import (
    DEFAULT_NUMBER_PATTERN,
    _extract_matches,
    _ocr_candidates,
)


class OCRModelConfigTest(unittest.TestCase):
    def test_model_validator_rejects_missing_or_empty_directories(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            paths = OCRModelPaths(
                detection=tmp_path / "det",
                recognition=tmp_path / "rec",
            )
            with self.assertRaisesRegex(OCRModelUnavailableError, "目录不存在"):
                validate_ocr_model_paths(paths)

            paths.detection.mkdir()
            paths.recognition.mkdir()
            with self.assertRaisesRegex(OCRModelUnavailableError, "目录为空"):
                validate_ocr_model_paths(paths)

    def test_model_validator_accepts_nonempty_local_model_directories(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            detection = tmp_path / "det"
            recognition = tmp_path / "rec"
            detection.mkdir()
            recognition.mkdir()
            (detection / "inference.pdiparams").write_bytes(b"model")
            (recognition / "inference.pdiparams").write_bytes(b"model")
            validate_ocr_model_paths(OCRModelPaths(detection, recognition))


class OCRRuntimeTest(unittest.TestCase):
    def test_cpu_budget_uses_75_percent_and_safety_cap(self):
        self.assertEqual(
            [default_cpu_thread_budget(v) for v in (1, 2, 4, 8, 12, 16)],
            [1, 1, 3, 6, 9, 12],
        )
        self.assertEqual(default_cpu_thread_budget(24), 16)
        self.assertEqual(default_cpu_thread_budget(32), 16)
        self.assertEqual(default_cpu_thread_budget(None), 4)
        self.assertEqual(default_cpu_thread_budget(0), 4)

    def test_gpu_budget_is_independent_and_capped(self):
        self.assertEqual(
            [default_gpu_thread_budget(v) for v in (1, 4, 8, 12, 16, 32)],
            [1, 1, 2, 3, 4, 4],
        )
        self.assertEqual(default_gpu_thread_budget(None), 1)

    def test_configured_thread_count_is_clamped_and_exported(self):
        with patch.dict(
            os.environ, {"LOCAL_FILE_ASSISTANT_OCR_THREADS": "20"}, clear=False
        ):
            config = configure_ocr_runtime("cpu", "cpu")
            self.assertEqual(os.environ["FLAGS_cpu_math_library_num_threads"], "16")
            self.assertEqual(os.environ["OMP_NUM_THREADS"], "16")
            self.assertEqual(os.environ["MKL_NUM_THREADS"], "16")
        self.assertEqual(config.thread_budget, 16)
        self.assertEqual(config.configured_thread_count, 20)
        self.assertIn("上限", config.fallback_reason or "")

    def test_cpu_detection_failure_uses_two_core_baseline(self):
        with patch.dict(os.environ, {}, clear=False):
            with patch("core.ocr.runtime.os.cpu_count", return_value=None):
                config = configure_ocr_runtime("auto", "cpu")
        self.assertIsNone(config.logical_cpu_count)
        self.assertEqual(config.cpu_count_for_budget, 2)
        self.assertEqual(config.thread_budget, 4)

    def test_importing_core_ocr_does_not_initialize_paddle_runtime(self):
        worker_root = Path(__file__).resolve().parents[1]
        command = (
            "import os, sys; "
            "os.environ.pop('FLAGS_cpu_math_library_num_threads', None); "
            "os.environ.pop('OMP_NUM_THREADS', None); "
            "os.environ.pop('MKL_NUM_THREADS', None); "
            "import core.ocr; "
            "assert 'paddle' not in sys.modules; "
            "assert 'paddleocr' not in sys.modules; "
            "assert 'OMP_NUM_THREADS' not in os.environ"
        )
        result = subprocess.run(
            [sys.executable, "-c", command],
            cwd=worker_root,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_runtime_disables_paddlex_model_host_check(self):
        with patch.dict(os.environ, {}, clear=False):
            configure_ocr_runtime("cpu", "cpu")
            self.assertEqual(
                os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"], "True"
            )


class TrackingNumberRecognizerTest(unittest.TestCase):
    def test_default_pattern_accepts_fourteen_digit_number(self):
        matches = _extract_matches(
            "7900 0000 0010 01",
            re.compile(DEFAULT_NUMBER_PATTERN, re.IGNORECASE),
        )
        self.assertEqual(matches, ["79000000001001"])

    def test_joins_adjacent_digit_fragments_and_discards_short_suffix(self):
        rows = [
            ("9346610532554", [188, 784, 599, 877], 0.987),
            ("9", [325, 1136, 354, 1171], 0.999),
            ("3", [357, 1145, 388, 1177], 0.997),
            ("346610532554", [374, 1143, 747, 1247], 0.984),
        ]
        candidates = _ocr_candidates(
            rows, re.compile(DEFAULT_NUMBER_PATTERN, re.IGNORECASE)
        )
        self.assertEqual([c.value for c in candidates], ["9346610532554"])

    def test_excludes_compact_printed_timestamp(self):
        rows = [
            ("20261010124331", [196, 362, 508, 423], 0.812),
            ("9338406893554", [311, 653, 771, 728], 0.988),
        ]
        candidates = _ocr_candidates(
            rows, re.compile(DEFAULT_NUMBER_PATTERN, re.IGNORECASE)
        )
        self.assertEqual([c.value for c in candidates], ["9338406893554"])


if __name__ == "__main__":
    unittest.main()
