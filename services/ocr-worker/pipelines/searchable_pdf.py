"""批量将图片转换为 PDF。

默认行为：
    每张图片生成一个同名的可搜索 PDF，输出到输入目录下的 ``pdf_output`` 文件夹。
    图片作为页面背景，OCR 结果作为不可见文字层。

示例：
    python batch_image_to_pdf.py
    python batch_image_to_pdf.py "D:\\图片"
    python batch_image_to_pdf.py "D:\\图片" -o "D:\\PDF" --overwrite
    python batch_image_to_pdf.py "D:\\图片" --merge
    python batch_image_to_pdf.py "D:\\图片" --no-ocr  # 仅生成图片 PDF

依赖：Pillow、PyMuPDF、PaddleOCR（本项目的 requirements.txt 已包含）。
"""

from __future__ import annotations

import argparse
import io
import sys
import tempfile
from pathlib import Path
from typing import Any, Optional

import fitz
from PIL import Image, ImageSequence

from core.ocr.engine import (
    choose_device,
    create_ocr_engine,
    extract_text_rows,
    normalize_bbox,
)
from core.ocr.runtime import configure_ocr_runtime


SUPPORTED_EXTENSIONS = {
    ".jpg",
    ".jpeg",
    ".png",
    ".bmp",
    ".gif",
    ".tif",
    ".tiff",
    ".webp",
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="批量将图片转换为带 OCR 文字层的可搜索 PDF。"
    )
    parser.add_argument(
        "folder",
        nargs="?",
        help="待处理的图片文件夹；不填写时运行后提示输入",
    )
    parser.add_argument(
        "-o",
        "--output",
        dest="output_dir",
        help="输出目录；默认是输入目录下的 pdf_output",
    )
    parser.add_argument(
        "--merge",
        metavar="NAME",
        nargs="?",
        const="merged.pdf",
        help="将所有图片合并成一个多页 PDF，可指定文件名（默认 merged.pdf）",
    )
    parser.add_argument(
        "--no-recursive",
        action="store_true",
        help="只处理输入目录当前层级，不扫描子目录",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="覆盖已经存在的 PDF；默认跳过已有文件",
    )
    parser.add_argument(
        "--device",
        default="gpu:0",
        help="OCR 设备：gpu:0、auto 或 cpu；默认强制使用 GPU",
    )
    parser.add_argument(
        "--ocr-max-side",
        type=int,
        default=2400,
        help="OCR 输入图片最长边上限，默认 2400；PDF 背景仍保留原图尺寸",
    )
    parser.add_argument(
        "--no-ocr",
        action="store_true",
        help="关闭 OCR，只生成图片 PDF（生成的 PDF 不含文字层）",
    )
    return parser.parse_args()


def get_input_dir(folder_arg: str | None) -> Path:
    folder_text = folder_arg or input("请输入图片文件夹路径：").strip().strip('"')
    if not folder_text:
        raise ValueError("未输入文件夹路径。")

    input_dir = Path(folder_text).expanduser().resolve()
    if not input_dir.exists():
        raise FileNotFoundError(f"文件夹不存在：{input_dir}")
    if not input_dir.is_dir():
        raise NotADirectoryError(f"路径不是文件夹：{input_dir}")
    return input_dir


def is_relative_to(path: Path, parent: Path) -> bool:
    """兼容较旧 Python 版本的 Path.is_relative_to。"""
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def find_images(input_dir: Path, output_dir: Path, recursive: bool) -> list[Path]:
    pattern = "**/*" if recursive else "*"
    image_paths = []
    for path in input_dir.glob(pattern):
        if not path.is_file():
            continue
        if is_relative_to(path.resolve(), output_dir):
            # 默认输出目录在输入目录内，避免二次扫描生成的文件。
            continue
        if path.suffix.lower() in SUPPORTED_EXTENSIONS:
            image_paths.append(path)
    return sorted(image_paths, key=lambda item: str(item).lower())


def image_frames(image_path: Path) -> list[Image.Image]:
    """读取图片并转换为适合 PDF 的 RGB 帧，支持 GIF/TIFF 多帧图片。"""
    with Image.open(image_path) as source:
        frames = []
        for frame in ImageSequence.Iterator(source):
            # copy 后才能安全地在 with 结束后使用图像数据。
            frames.append(frame.convert("RGB").copy())
    return frames


class OCRRunner:
    """批处理期间复用同一个 OCR 引擎，避免每张图片重复加载模型。"""

    def __init__(self, requested_device: str, max_side: int) -> None:
        if max_side <= 0:
            raise ValueError("--ocr-max-side 必须大于 0")
        self.requested_device = requested_device
        self.max_side = max_side
        self._engine: Optional[Any] = None
        self.actual_device: Optional[str] = None

    def prepare(self) -> None:
        if self._engine is not None:
            return

        configure_ocr_runtime(self.requested_device, "cpu")
        actual_device = choose_device(self.requested_device)
        if (
            self.requested_device.strip().lower().startswith("gpu")
            and not actual_device.lower().startswith("gpu")
        ):
            raise RuntimeError(
                "GPU 不可用，已阻止回退到 CPU。请确认已安装 GPU 版 PaddlePaddle、"
                "CUDA 驱动可用，并且 nvidia-smi 能检测到显卡。"
            )
        configure_ocr_runtime(self.requested_device, actual_device)
        self.actual_device = actual_device
        self._engine = create_ocr_engine(actual_device)

    @staticmethod
    def _to_png_bytes(frame: Image.Image) -> bytes:
        buffer = io.BytesIO()
        frame.save(buffer, format="PNG")
        return buffer.getvalue()

    def recognize(
        self, frame: Image.Image
    ) -> list[tuple[str, Any, Any]]:
        self.prepare()
        original_width, original_height = frame.size
        resize_ratio = min(
            1.0,
            self.max_side / max(original_width, original_height),
        )
        ocr_frame = frame
        if resize_ratio < 1.0:
            resampling = getattr(Image, "Resampling", Image).LANCZOS
            ocr_frame = frame.resize(
                (
                    max(1, round(original_width * resize_ratio)),
                    max(1, round(original_height * resize_ratio)),
                ),
                resampling,
            )

        temporary_path: Optional[Path] = None
        try:
            with tempfile.NamedTemporaryFile(
                prefix="batch_image_pdf_",
                suffix=".png",
                delete=False,
            ) as temporary_file:
                temporary_file.write(self._to_png_bytes(ocr_frame))
                temporary_path = Path(temporary_file.name)

            results = self._engine.predict(str(temporary_path))  # type: ignore[union-attr]
            rows: list[tuple[str, Any, Any]] = []
            for result in list(results) if results is not None else []:
                for text, box, score in extract_text_rows(result):
                    normalized_box = normalize_bbox(box)
                    if normalized_box is not None and resize_ratio < 1.0:
                        normalized_box = tuple(
                            value / resize_ratio for value in normalized_box
                        )
                    rows.append((str(text), normalized_box, score))
            return rows
        finally:
            if temporary_path is not None:
                try:
                    temporary_path.unlink(missing_ok=True)
                except OSError:
                    pass


def _find_embedded_cjk_font() -> Optional[Path]:
    """优先查找可嵌入的中文 TTF，生成带 Unicode 映射的文字层。"""
    project_root = Path(__file__).resolve().parents[1]
    candidates = [
        project_root / "resources" / "fonts" / "NotoSansSC-Regular.ttf",
        project_root / "resources" / "fonts" / "simhei.ttf",
        Path(r"C:\Windows\Fonts\simhei.ttf"),
        Path(r"C:\Windows\Fonts\simsunb.ttf"),
        Path(r"C:\Windows\Fonts\Deng.ttf"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _insert_invisible_text_layer(
    page: Any, rows: list[tuple[str, Any, Any]]
) -> int:
    """把 OCR 文本以 PDF 隐形文本模式写入页面，保留文字选择和提取能力。"""
    embedded_cjk_font = _find_embedded_cjk_font()
    page_width = float(page.rect.width)
    page_height = float(page.rect.height)
    fallback_y = 18.0
    inserted = 0

    for text, box, _score in rows:
        text = str(text).strip()
        if not text:
            continue

        bbox = normalize_bbox(box)
        if bbox is not None:
            x0, y0, x1, y1 = bbox
            x0 = max(0.0, min(float(x0), max(0.0, page_width - 1)))
            y0 = max(0.0, min(float(y0), max(0.0, page_height - 1)))
            x1 = max(x0 + 1.0, min(float(x1), page_width))
            y1 = max(y0 + 1.0, min(float(y1), page_height))
            fontsize = max(4.0, min(48.0, (y1 - y0) * 0.85))
            point = (x0, min(page_height - 1.0, max(fontsize + 1.0, y1)))
        else:
            fontsize = 10.0
            point = (2.0, min(page_height - 1.0, fallback_y))
            fallback_y += fontsize + 4.0

        try:
            insert_kwargs = {
                "fontsize": fontsize,
                "render_mode": 3,
            }
            if embedded_cjk_font is not None:
                insert_kwargs.update(
                    {
                        "fontname": "embedded-cjk",
                        "fontfile": str(embedded_cjk_font),
                    }
                )
            else:
                insert_kwargs["fontname"] = "china-s"
            page.insert_text(point, text, **insert_kwargs)
        except Exception:
            # 字体嵌入失败时先回退到内置中文字体，再退到 helv。
            try:
                page.insert_text(
                    point,
                    text,
                    fontsize=fontsize,
                    fontname="china-s",
                    render_mode=3,
                )
            except Exception:
                page.insert_text(
                    point,
                    text,
                    fontsize=fontsize,
                    fontname="helv",
                    render_mode=3,
                )
        inserted += 1
    return inserted


def _append_image_pages(
    document: Any,
    image_path: Path,
    ocr_runner: Optional[OCRRunner],
) -> int:
    text_count = 0
    frames = image_frames(image_path)
    if not frames:
        raise ValueError("图片没有可用帧")

    for frame in frames:
        page = document.new_page(width=float(frame.width), height=float(frame.height))
        page.insert_image(page.rect, stream=OCRRunner._to_png_bytes(frame))
        if ocr_runner is not None:
            text_count += _insert_invisible_text_layer(
                page,
                ocr_runner.recognize(frame),
            )
    return text_count


def save_image_as_pdf(
    image_path: Path,
    pdf_path: Path,
    overwrite: bool,
    ocr_runner: Optional[OCRRunner],
) -> tuple[bool, int]:
    if pdf_path.exists() and not overwrite:
        print(f"跳过（已存在）：{pdf_path}")
        return False, 0

    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    document = fitz.open()
    try:
        text_count = _append_image_pages(document, image_path, ocr_runner)
        document.save(str(pdf_path), garbage=4, deflate=True)
    finally:
        document.close()
    return True, text_count


def save_merged_pdf(
    image_paths: list[Path],
    pdf_path: Path,
    overwrite: bool,
    ocr_runner: Optional[OCRRunner],
) -> tuple[int, int, int]:
    if pdf_path.exists() and not overwrite:
        print(f"跳过（已存在）：{pdf_path}")
        return 0, len(image_paths), 0

    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    document = fitz.open()
    success = 0
    failed = 0
    text_count = 0
    try:
        for image_path in image_paths:
            try:
                text_count += _append_image_pages(document, image_path, ocr_runner)
                success += 1
            except Exception as error:  # noqa: BLE001 - 单个坏文件不应中断批处理
                failed += 1
                print(f"失败：{image_path}（{error}）")

        if success == 0:
            raise ValueError("没有可写入 PDF 的图片。")
        document.save(str(pdf_path), garbage=4, deflate=True)
    finally:
        document.close()
    return success, failed, text_count


def run(args: argparse.Namespace) -> int:
    input_dir = get_input_dir(args.folder)
    output_dir = (
        Path(args.output_dir).expanduser().resolve()
        if args.output_dir
        else input_dir / "pdf_output"
    )

    image_paths = find_images(
        input_dir,
        output_dir,
        recursive=not args.no_recursive,
    )
    if not image_paths:
        print(f"未找到支持的图片文件：{input_dir}")
        print(f"支持格式：{', '.join(sorted(SUPPORTED_EXTENSIONS))}")
        return 0

    print(f"找到 {len(image_paths)} 个图片文件。")
    ocr_runner: Optional[OCRRunner] = None
    if args.no_ocr:
        print("模式：快速图片型 PDF；未执行 OCR，输出文件不含文字层。")
    else:
        ocr_runner = OCRRunner(args.device, args.ocr_max_side)
        print("正在初始化 OCR 引擎（只初始化一次，后续图片复用）……")
        try:
            ocr_runner.prepare()
        except Exception as error:  # noqa: BLE001 - 给命令行输出明确原因
            print(f"错误：OCR 引擎初始化失败：{error}", file=sys.stderr)
            return 2
        print(
            "模式：可搜索 PDF；图片作为背景，OCR 结果写入不可见文字层。"
            f" OCR 设备：{ocr_runner.actual_device}。"
        )
    success = 0
    failed = 0

    if args.merge:
        merge_name = args.merge if args.merge.lower().endswith(".pdf") else f"{args.merge}.pdf"
        merge_path = output_dir / merge_name
        success, failed, text_count = save_merged_pdf(
            image_paths,
            merge_path,
            args.overwrite,
            ocr_runner,
        )
        print(f"合并完成：{merge_path}，文字层共写入 {text_count} 段。")
    else:
        for image_path in image_paths:
            relative_path = image_path.relative_to(input_dir)
            pdf_path = (output_dir / relative_path).with_suffix(".pdf")
            try:
                created, text_count = save_image_as_pdf(
                    image_path,
                    pdf_path,
                    args.overwrite,
                    ocr_runner,
                )
                if created:
                    success += 1
                    if ocr_runner is not None and text_count == 0:
                        print(
                            f"警告：{image_path} 未识别到文字，生成的 PDF 可能没有文字层。"
                        )
                    print(
                        f"完成：{image_path} -> {pdf_path}（文字层 {text_count} 段）"
                    )
            except Exception as error:  # noqa: BLE001 - 继续处理其他图片
                failed += 1
                print(f"失败：{image_path}（{error}）")

    print(f"处理结束：成功 {success} 个，失败 {failed} 个，输出目录：{output_dir}")
    return 1 if failed else 0


def main() -> int:
    try:
        return run(parse_args())
    except (KeyboardInterrupt, EOFError):
        print("\n已取消。")
        return 130
    except (FileNotFoundError, NotADirectoryError, ValueError) as error:
        print(f"错误：{error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
