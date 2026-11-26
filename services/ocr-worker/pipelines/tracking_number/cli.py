"""快递单号识别命令行入口。"""

from __future__ import annotations

import argparse
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Iterable, List, Optional, Sequence

from core.ocr.engine import IMAGE_EXTENSIONS, choose_device, create_ocr_engine
from core.ocr.runtime import configure_ocr_runtime

from .recognizer import (
    DEFAULT_NUMBER_PATTERN,
    RecognitionResult,
    WaybillRecognizer,
)


def _parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="用条码解码 + 现有 PaddleOCR 识别快递单号"
    )
    parser.add_argument(
        "--input",
        type=Path,
        help="单张图片，或包含图片的目录（递归扫描）；省略时会提示输入文件夹路径",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("tracking_number/output/识别结果.xlsx"),
        help="Excel 输出路径，默认 tracking_number/output/识别结果.xlsx",
    )
    parser.add_argument(
        "--device",
        default="auto",
        help="OCR 设备：auto、cpu 或 gpu:0；默认 auto",
    )
    parser.add_argument(
        "--number-regex",
        default=DEFAULT_NUMBER_PATTERN,
        help="号码匹配正则；默认匹配 12–14 位数字单号",
    )
    parser.add_argument(
        "--inter-image-delay",
        type=float,
        default=0.0,
        help="每张图片识别完成后的暂停秒数；默认 0，不暂停",
    )
    return parser.parse_args(argv)


def _resolve_images(input_path: Path) -> List[Path]:
    if not input_path.exists():
        raise FileNotFoundError("输入路径不存在：%s" % input_path)
    if input_path.is_file():
        if input_path.suffix.lower() not in IMAGE_EXTENSIONS:
            raise ValueError("输入文件不是支持的图片格式：%s" % input_path)
        return [input_path.resolve()]
    if not input_path.is_dir():
        raise ValueError("输入路径不是文件或目录：%s" % input_path)
    return sorted(
        path.resolve()
        for path in input_path.rglob("*")
        if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
    )


def _write_excel(output_path: Path, results: Iterable[RecognitionResult]) -> None:
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
        from openpyxl.utils import get_column_letter
    except ImportError as exc:
        raise RuntimeError("导出 Excel 需要 openpyxl，请安装项目 requirements.txt 依赖。") from exc

    output_path.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = [
        "序号",
        "图片",
        "图片路径",
        "条码号码",
        "OCR候选",
        "自动采用号码",
        "OCR建议号码",
        "条码制式",
        "状态",
        "说明",
    ]
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "快递单号识别"
    sheet.append(fieldnames)
    for cell in sheet[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="285F8F")
        cell.alignment = Alignment(horizontal="center")
    for index, result in enumerate(results, start=1):
        row = result.to_csv_row()
        sheet.append([
            index,
            result.image_path.name,
            str(result.image_path),
            row["条码号码"],
            row["OCR候选"],
            row["自动采用号码"],
            row["OCR建议号码"],
            row["条码制式"],
            row["状态"],
            row["说明"],
        ])
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    for column_index, width in enumerate((8, 28, 58, 22, 44, 22, 22, 18, 30, 48), start=1):
        sheet.column_dimensions[get_column_letter(column_index)].width = width
    for row in sheet.iter_rows(min_row=2):
        for cell in row:
            cell.alignment = Alignment(vertical="top", wrap_text=True)
    workbook.save(output_path)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = _parse_args(argv)
    try:
        if args.inter_image_delay < 0:
            raise ValueError("图片间隔不能是负数。")
        input_value = args.input
        if input_value is None:
            typed_path = input("请输入图片文件夹路径：").strip().strip('"')
            if not typed_path:
                raise ValueError("没有输入文件夹路径。")
            input_value = Path(typed_path)
        images = _resolve_images(input_value.expanduser())
        if not images:
            raise ValueError("输入目录中没有找到支持的图片。")

        configure_ocr_runtime(args.device, "cpu")
        actual_device = choose_device(args.device)
        runtime = configure_ocr_runtime(args.device, actual_device)
        print(runtime.log_message)
        print("正在初始化项目已有的 PaddleOCR 模型……")
        ocr_engine = create_ocr_engine(actual_device)
        recognizer = WaybillRecognizer(ocr_engine, args.number_regex)
    except Exception as exc:
        print("初始化失败：%s" % exc, file=sys.stderr)
        return 2

    results: List[RecognitionResult] = []
    for index, image_path in enumerate(images, start=1):
        try:
            result = recognizer.recognize(image_path)
        except Exception as exc:
            result = RecognitionResult(
                image_path=image_path,
                barcode_values=(),
                barcode_formats=(),
                ocr_candidates=(),
                accepted_number=None,
                suggested_number=None,
                status="processing_error",
                detail=str(exc),
            )
        results.append(result)
        number = result.accepted_number or result.suggested_number or "无候选"
        print(
            "[%d/%d] %s：%s（%s）"
            % (index, len(images), image_path.name, number, result.status_label)
        )
        if args.inter_image_delay > 0:
            time.sleep(args.inter_image_delay)

    output_path = args.output.expanduser().resolve()
    try:
        _write_excel(output_path, results)
    except (OSError, RuntimeError) as exc:
        print("无法写入结果文件：%s" % exc, file=sys.stderr)
        return 2

    counts = Counter(result.status for result in results)
    review_count = sum(
        count
        for status, count in counts.items()
        if status not in {"matched", "barcode_only"}
    )
    print("识别完成：%d 张图片，%d 张需要复核。" % (len(results), review_count))
    print("结果文件：%s" % output_path)
    return 1 if counts.get("processing_error") else 0


if __name__ == "__main__":
    raise SystemExit(main())
