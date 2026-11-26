# 二期 HTTP 服务接口预留 (`api/`)

二期将在此目录增加 FastAPI 入口，为 `apps/web` 提供远程/内网 OCR 推理能力：

- `GET /health` — 检查 PaddleOCR 就绪状态与设备类型 (`gpu:0` / `cpu`)
- `POST /api/v1/waybill/recognize` — 调用 `pipelines/tracking_number/` 返回条码与 OCR 候选及坐标
- `POST /api/v1/pdf/searchable` — 调用 `pipelines/searchable_pdf.py` 生成可搜索文字层 PDF
