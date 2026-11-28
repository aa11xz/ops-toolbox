# ADR 004: 纯浏览器双层快递单号识别架构（路线 C）与跨模块内存联动

- **状态**：已批准并实施（Phase 2 / v2.0）
- **日期**：2026-11-28
- **关联文档**：`docs/PRD.md`、`docs/ARCHITECTURE.md`、`docs/adr/001-browser-first-and-ocr-split.md`、`docs/adr/003-public-repo-privacy-and-model-hosting.md`

---

## 1. 背景与约束

二期需要上线 **B2 快递单号识别**，核心业务场景为：
- 日常一次处理几十到几百张快递面单照片，需同时支持**电脑批量导入**与**手机相册多选/现场拍照**；
- 使用者多为非技术人员，直接打开 `https://aa11xz.github.io/ops-toolbox/` 即可使用，不希望折腾 Python 环境、内网 HTTPS 穿透或维护常开机电脑；
- 面单原图包含收件人手机号与地址，用户要求零费用、零第三方云端上传的绝对隐私底线；
- GitHub Pages 为纯静态 HTTPS 托管，无法提供 COOP/COEP 响应头（不支持 `SharedArrayBuffer` 多线程 WASM），且 Git 仓库严禁提交大体积模型二进制。

---

## 2. 核心架构决策

### 决策 1：纯浏览器双层串级引擎（`zxing-wasm` + 轻量化 `onnxruntime-web`）
1. **第 1 关（极速一维条码，`zxing-wasm/reader`，~0.9 MB）**：
   - 强制限定仅解码快递常用一维码（`Code128`、`Code39`、`Code93`、`ITF`），**从源头禁用所有二维码（QRCode / DataMatrix / Aztec / PDF417）及商品条码（EAN-13 / EAN-8 / UPC）**，彻底避免包装箱 13 位商品码与菜鸟二维码误报。
   - 默认运行**「智能分层极速模式」**：过滤后若得到唯一合规单号（含同面单主副联相同条码自动去重合并），~20ms 直接绿灯采用，跳过 AI OCR 推理，兼顾手机续航与 200 张批量速度；界面同时保留**「严格双核模式」**开关。
2. **第 2 关（轻量化英数 AI 模型，`onnxruntime-web/wasm`，单线程 SIMD，`numThreads = 1`）**：
   - 选用开源 Apache-2.0 的 **PP-OCRv4 Mobile 检测（`det.onnx`，~4.5 MB）** + **PP-OCRv5 Mobile 英数识别（`rec.onnx`，~7.5 MB，`H=48`，438 字符字典）**；
   - 使用纯 TypeScript 实现 DBNet 连通域提框与 CTC 贪心解码（**零 `opencv.js` 8MB 依赖**），全部运行在常驻 Web Worker 中，首次按需下载并持久化进浏览器 `Cache Storage`（下次离线可用）。
   - 保留老脚本的「局部条码补扫绝活」：若整图未扫出条码但本地 AI 定位到数字行，则自动裁出数字行正上方窄条并做灰度对比度拉伸后再扫一次 `zxing-wasm`。

### 决策 2：多码防错原则（一图一单，绝不瞎猜）
- 默认单号预设为「国内主流快递全兼容」（12–15 位纯数字 + `SF`/`YT`/`JT`/`JD`/`DPK`/国际 UPU S10 字母前缀），自动剔除 11 位手机号、14 位 `YYYYMMDDHHMMSS` 打印时间戳及 18–19 位电商订单号；支持一键切换「仅 12–14 位纯数字」严格模式。
- 过滤后一张图内仍存在 ≥2 个不同合规单号时，绝不自动猜测，强制拦截进「左图右改」人工复核台，在原图画框标出 ①/② 并自动局部放大单号区，供一键点选或回车确认。
- 凡纯 AI 识别（无条码校验位印证）项一律进入复核台建议人工快速核对。

### 决策 3：构建期同源静态托管，零模型二进制进入 Git 历史
- 通过 `scripts/fetch-ocr-models.mjs` 在本地开发与 GitHub Actions `deploy-pages.yml` 构建阶段自动拷贝 `.wasm` 并拉取 `.onnx` 模型至 `apps/web/public/wasm/` 与 `apps/web/public/models/`；
- `.gitignore` 与 `scripts/check-privacy.mjs` 联合确保上述暂存目录永远不会被 `git add` 入库；部署后前端 100% 从同源 `https://aa11xz.github.io/ops-toolbox/` 加载，免除国内移动端第三方 CDN 被墙或 CORS 问题。

### 决策 4：纯内存跨模块流转（`platform/handoff/ToolHandoffContext`）
- 为支持「识别完单号一键带入模块 1 物流对账」同时严守 `tools/<A>` 不得 import `tools/<B>` 的架构红线，在 `platform/handoff/` 增加纯内存 React Context；
- 载荷绝不写入 `localStorage`/`sessionStorage`，目标插件消费后立即清空内存。

---

## 3. 后果与后续扩展（Phase 3 预留）
- **优势**：零成本、零运维、100% 隐私不出设备、电脑/手机打开即用；在清晰面单上可达 20ms/张级别极速处理。
- **取舍**：纯浏览器轻量模型专精数字与字母单号，极度折皱/反光烂图需进复核台人工核对；**B3 全中文可搜索 PDF**延后至三期。
- **平滑演进**：`ocr-waybill` 已在高级设置中保留外部 OCR 端点配置位，且底层计算与 UI 彻底解耦，三期如需接入云端视觉大模型 API 或自有 GPU 电脑（`services/ocr-worker/`），只需新增 Provider 即可无缝切换。
