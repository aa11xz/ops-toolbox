# 快递单号双链路识别

此功能单独保存在 tracking_number/，不改变现有 OCR 主流程。每张图片会经过两条识别链路：

1. ZXing-C++ 尝试解码条形码，并读取号码、码制和条码位置。
2. 调用项目现有 PaddleOCR 模型识别印刷数字。默认号码规则兼容 12–14 位，并会合并同一行被拆分的数字框。
3. 比较条码与 OCR 号码。两路一致时自动采用；只有条码结果时保留条码号码；只有 OCR 结果、两路冲突或出现多个不同号码时标记为人工复核。

当全图 OCR 没有找到号码或存在多个候选时，程序会根据数字框裁出号码行并在内存中复识；类似 `YYYYMMDDHHMMSS` 的 14 位打印时间会从 OCR 候选中排除。

条码解码使用原图；ZXing-C++ 默认会尝试不同方向和缩小后的图像。OCR 使用项目配置的本地检测模型和识别模型。识别结果只输出号码候选、来源和状态，不把面单上的地址或电话写进结果表。

## 安装

在项目使用的同一个 Python 环境中安装条码库：

~~~powershell
python -m pip install -r tracking_number/requirements.txt
~~~

PaddleOCR、PaddlePaddle、Pillow 和 OpenCV 仍使用项目根目录已有的依赖配置。OCR 模型需要按 resources/models/README.md 放置在本地模型目录中。

## 运行

从项目根目录启动后，直接粘贴图片文件夹路径即可；程序会递归识别其中的图片，并导出 Excel：

~~~powershell
python -m pipelines.tracking_number
~~~

默认结果保存在 `tracking_number/output/识别结果.xlsx`。也可以指定输入和导出位置：

单张图片：

~~~powershell
python -m pipelines.tracking_number --input "input/images/sample.jpg"
~~~

扫描一个目录（含子目录），并指定 Excel 保存位置：

~~~powershell
python -m pipelines.tracking_number --input "input/images" --output "output/tracking_numbers.xlsx"
~~~

也可以指定 OCR 设备：

~~~powershell
python -m pipelines.tracking_number --input "input/images" --device cpu
~~~

当前环境支持 GPU 时，默认的 auto 会选择 gpu:0；也可以明确指定：

~~~powershell
python -m pipelines.tracking_number --input "input/images" --device gpu:0
~~~

GPU 推理需要 CUDA 版 PaddlePaddle，并且 CUDA/cuDNN 运行库要与该版本兼容。

默认号码规则匹配 12–14 位数字号码，兼容当前样图中的 13 位 EMS 和 14 位中通单号。若处理其他格式，可传入自定义 Python 正则，例如：

~~~powershell
python -m pipelines.tracking_number --input "input/images" --number-regex "(?<![A-Z0-9])[A-Z0-9]{10,20}(?![A-Z0-9])"
~~~

Excel 包含图片名和完整路径、条码号码、OCR 候选、自动采用号码、OCR 建议号码、条码制式、识别状态和说明，并带有筛选和冻结表头。主要状态：

| 状态 | 处理方式 |
| --- | --- |
| 条码与 OCR 一致 | 自动采用号码 |
| 仅条码识别 | 保留解码号码 |
| 仅 OCR 识别，待复核 | 看 OCR 建议号码后人工确认 |
| 条码与 OCR 冲突，待复核 | 不自动采用任何号码 |
| 存在多个号码，待复核 | 人工选择正确面单 |
| 未识别 | 检查图片质量或号码规则 |

此版本是可单独运行的本地命令行流程；它不会自动改动 GUI 或现有 OCR Excel 输出。
