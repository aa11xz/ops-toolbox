# `services/ocr-worker` — 二期 AI OCR 服务与命令行归档

本目录保留原 Python 项目中与**本地 PaddleOCR + ZXing-C++ 快递单号双链路识别**及**可搜索中文文字层 PDF**相关的核心代码，已彻底剥离真实业务数据、旧 GUI 桌面壳与 165MB 模型二进制文件。

## 模型放置说明
- `PP-OCRv5_server_det/` 与 `PP-OCRv5_server_rec/` 权重文件不进 Git 源码树，请从仓库 **GitHub Releases** 下载后放置到 `resources/models/`（详见 `resources/models/README.md`）。

## 运行单元测试
```bash
python -m unittest discover -s tests -v
```
