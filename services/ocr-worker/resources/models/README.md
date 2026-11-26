# OCR 本地模型目录（二期推理用）

请从本仓库的 **GitHub Releases** 下载模型压缩包并解压至此目录，确保结构如下：

- `PP-OCRv5_server_det/`：中文文本检测模型（含 `inference.pdiparams` 等文件）
- `PP-OCRv5_server_rec/`：中文文本识别模型（含 `inference.pdiparams` 等文件）

如需自定义模型路径，可设置环境变量：
- `LOCAL_FILE_ASSISTANT_OCR_MODEL_DIR`
- `LOCAL_FILE_ASSISTANT_OCR_DET_MODEL_DIR`
- `LOCAL_FILE_ASSISTANT_OCR_REC_MODEL_DIR`
