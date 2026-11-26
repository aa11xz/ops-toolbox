# ADR-003：Public 公开仓库脱敏规范与 165MB 模型托管策略

- **状态**：已采纳（2026-11-26）
- **决策者**：项目负责人 & 架构规划

## 背景与问题
GitHub 免费账号仅支持 **Public（公开）仓库**免费开启 GitHub Pages，使非技术人员无需登录即可通过公网链接访问。同时原项目目录中存在：
1. 165.18MB 的 PaddleOCR 模型文件（两个 `.pdiparams` 各约 80MB+）；
2. 真实业务导出的 `.xlsx`、含真实手机号与仓库地址的 `merge_config.json`、含本机微信路径的 JSON 报告以及真实单号测试图片。

## 决策
1. **公开仓库零敏感数据原则**：
   - 允许仓库设为 Public，但**严禁**任何真实业务文件、真实店铺名、手机号、仓库地址、真实订单/运单号、本机开发路径进入 Git 仓库；
   - 原 `merge_config.json` 替换为完全虚构脱敏后的 `merge_config.example.json`；
   - 所有测试夹具与原型演示数据必须使用明显虚构样本，并由 `scripts/check-privacy.mjs` 在每次 CI 自动拦截。
2. **模型权重不进 Git 源码树，也不使用 Git LFS**：
   - Git LFS 免费账户每月仅有 1GB 流量额度，容易被拉取耗尽；
   - 165MB PaddleOCR 模型权重（`PP-OCRv5_server_det`、`PP-OCRv5_server_rec`）统一挂在 **GitHub Releases** 作为资产附件（单文件上限 2GB、免费不限流量），并在 `services/ocr-worker/resources/models/README.md` 提供下载存放指引。

## 影响
- **正面**：Git 仓库体积始终控制在数 MB 以内，克隆与 GitHub Actions 构建秒级完成，彻底消除公开仓库数据泄露隐患。
- **代价与缓解**：二期部署本地 OCR 服务时需多执行一步从 Releases 下载模型，将在二期提供一键校验/下载脚本。
