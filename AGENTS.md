# AGENTS.md — 轻舟办公台 (`ops-toolbox`) 多 Agent 协作与交接总宪章

> **给后续接手的 AI Agent / 开发者**：在修改任何代码前，请务必先通读本文件。本仓库以「插件化垂直切片 + 严格架构护栏 + 公开仓库零隐私泄漏」为核心原则设计，所有约束均会在阶段 2 由自动化脚本与测试强制校验。

---

## 1. 项目概览与当前状态

- **项目名称**：轻舟办公台 (`ops-toolbox`)
- **仓库定位**：Public 开源仓库（`aa11xz/ops-toolbox`），通过 GitHub Pages 提供免安装、100% 浏览器本地计算的电商/财务办公工具箱。
- **当前生命周期阶段**：**第一期（物流对账、发票解析、批量图转 PDF）与第二期（路线 C 纯浏览器双层 AI 快递单号识别 + 模块 1 内存直传联动）均已上线**（`v2.0`）；第三期（B3 中文可搜索 PDF / 可选云端或本地 GPU 增强）按需扩展。
- **核心原则**：
  - 全部在线工具（含二期快递单号条码 + 轻量化 ONNX AI 识别）均在用户浏览器内存 + Web Worker 中完成，**业务数据与面单图片绝不离开本机**。
  - 重型全中文 OCR 能力（165MB PaddleOCR + ZXing-C++）归档在独立目录 `services/ocr-worker/`，供未来三期或内网按需扩展。

### 推荐阅读顺序
1. `AGENTS.md`（本文件 — 架构红线、目录地图与新增工具 SOP）
2. `docs/PRD.md`（完整产品需求、A1+B4 融合逻辑、B1-PDF 规则、B3 规格与二期规划）
3. `docs/ARCHITECTURE.md`（插件契约、`ExecutionProvider` 抽象、大表性能与部署流水线）
4. `docs/adr/`（关键技术决策背景，防止推翻既定架构走回头路）
5. `prototype/index.html`（阶段 1 已验收的交互与视觉基准）

---

## 2. 目标 Monorepo 目录地图（阶段 2 全景）

```text
ops-toolbox/
├── AGENTS.md                              # 多 Agent 协作总宪章（本文件）
├── README.md                              # 对外说明与使用入口
├── docs/
│   ├── PRD.md                             # 产品需求文档
│   ├── ARCHITECTURE.md                    # 平台+插件架构与扩展指南
│   └── adr/                               # 架构决策记录 (001~003...)
├── prototype/
│   └── index.html                         # 阶段 1 零构建交互原型
├── apps/
│   └── web/                               # [阶段2] 纯前端工作台 (Vite + React + TS)
│       ├── public/
│       │   └── merge_config.example.json  # 脱敏示例配置模板
│       └── src/
│           ├── platform/                  # 稳定底座层（极少改动）
│           │   ├── registry/              #   ToolPlugin 契约与全局插件注册表
│           │   ├── execution/             #   统一执行器（Browser Worker / Remote HTTP）
│           │   ├── handoff/               #   纯内存跨插件数据流转桥（不落盘、零耦合）
│           │   ├── ocr/                   #   共享浏览器 ONNX OCR 引擎（en_waybill + ch_general）
│           │   ├── excel/                 #   公共 Excel IO、19位单号保护、统一样式导出
│           │   ├── storage/               #   带 schemaVersion 迁移的 localStorage 方案管理
│           │   ├── ui/                    #   公共账簿风格 UI 组件与错误边界
│           │   └── layout/                #   自动读取 registry 渲染侧边栏与壳层
│           ├── tools/                     # 垂直业务插件层（高内聚、互相完全隔离）
│           │   ├── _template/             #   ★ 复制即用的新工具标准模板
│           │   ├── logistics-reconcile/   #   插件1：物流合并与对账 (A1 升级融合 B4)
│           │   ├── invoice-pdf/           #   插件2：PDF 发票文字层解析 (原 B1-PDF)
│           │   ├── image-to-pdf/          #   插件3：批量图片转 PDF（支持本地中文可搜索文字层）
│           │   └── ocr-waybill/           #   插件4：纯浏览器条码 + 轻量 ONNX 单号识别与复核台
│           └── __tests__/
│               └── architecture.test.ts   # ★ 架构边界自动化测试
├── services/
│   └── ocr-worker/                        # [阶段2] 二期 Python OCR 独立包（零数据/零模型）
│       ├── AGENTS.md                      #   Python 子模块接手说明
│       ├── core/ocr/                      #   PaddleOCR 引擎封装与设备探测
│       ├── pipelines/                     #   tracking_number/ 与 searchable_pdf.py
│       ├── api/                           #   [二期预留] FastAPI HTTP 接口
│       ├── resources/models/README.md     #   GitHub Releases 165MB 模型下载指引
│       ├── tests/
│       └── requirements.txt
├── scripts/
│   └── check-privacy.mjs                  # [阶段2] 公开仓库脱敏与大文件门禁脚本
├── .github/workflows/                     # [阶段2] ci.yml 与 deploy-pages.yml
├── package.json
└── pnpm-workspace.yaml
```

---

## 3. 强制架构不变量（Architectural Invariants）

以下 5 条红线将在阶段 2 由 `apps/web/src/__tests__/architecture.test.ts` 自动扫描 AST / Import 语句强制校验，**任何提交不得违反**：

1. **垂直插件严格隔离**：`apps/web/src/tools/<A>/` 禁止直接或间接 `import` 另一个插件 `apps/web/src/tools/<B>/` 下的任何文件。跨工具复用必须下沉至 `apps/web/src/platform/`。
2. **纯计算核零 UI 依赖**：所有 `apps/web/src/tools/*/core/` 目录下的文件必须是纯 TypeScript 算法，**严禁导入** `react`、`react-dom`、JSX 或访问浏览器 DOM（`window`、`document`），确保同一套核心逻辑既可在 Web Worker 运行，也可直接在 Node/Vitest 中 100% 单元测试。
3. **单向依赖方向**：`platform/` 禁止导入具体工具业务代码（唯一例外是 `platform/registry/index.ts` 汇总注册各插件的 `manifest` 或懒加载入口）。
4. **重计算不阻塞主线程**：涉及 Excel（万行级读写）、PDF（`pdfjs-dist` 解析）与图片合成（`pdf-lib`）的耗时计算，必须通过 `platform/execution/` 调度 Web Worker 执行，并上报标准化 `TaskProgressEvent`。
5. **配置必须带版本号**：所有写入 `localStorage` 或导出为 JSON 的用户配置（包括物流对账 `merge_config.json`）必须包含 `schemaVersion` 字段及对应的向后兼容迁移函数（`migrateConfig`）。

---

## 4. 公开仓库安全与隐私红线（Public Repo Guardrails）

本仓库最终部署为 **Public 公开仓库**，以下内容**绝对禁止**出现在源码、文档、测试夹具（fixtures）、示例或提交历史中（阶段 2 由 `scripts/check-privacy.mjs` 自动阻断）：

- ❌ 任何真实店铺名、供应商/客户公司真实名称、真实人名；
- ❌ 任何真实手机号、座机号、真实仓库详细地址、真实税号；
- ❌ 任何真实订单号、运单号、售后单号、发票号；
- ❌ 任何本机绝对路径或聊天软件目录（如个人用户目录、本地 Conda 路径、微信缓存路径等）；
- ❌ 任何真实业务 `.xlsx` / `.pdf` / 面单图片文件；
- ❌ 任何超过 5MB 的二进制文件或 PaddleOCR 模型权重（`.pdiparams` / `.pdmodel` / `.onnx`）。165MB OCR 模型仅通过 GitHub Releases 附件分发。

> 测试与原型必须使用明显虚构的脱敏数据（如 `示范店A`、`星河纺织有限公司`、`6900000000000001001`、`79000000001001`）。

---

## 5. 新增工具插件 5 步标准 SOP

当需要扩展第 5、第 6 个办公自动化工具时，请严格按以下步骤操作（无需阅读或改动其他业务工具代码）：

1. **复制模板**：将 `apps/web/src/tools/_template/` 复制为 `apps/web/src/tools/<new-tool-id>/`。
2. **声明契约与配置**：完善 `manifest.ts`（ID、名称、分类、`status: 'active' | 'beta' | 'planned'`、`executionMode`）与 `schema.ts`（定义 `schemaVersion` 及默认配置）。
3. **编写纯计算核与脱敏测试**：在 `core/` 实现无 UI 依赖的纯 TS 逻辑，在 `fixtures/` 放入虚构测试数据，在 `__tests__/` 编写 Vitest 单元测试。
4. **封装 Worker 与界面**：在 `worker.ts` 接入 `platform/execution/`；在 `ui/` 中使用 `platform/ui/` 的统一样式组件完成视图（禁止在 `ui/` 中写核心业务计算）。
5. **注册与全量校验**：在 `apps/web/src/platform/registry/index.ts` 添加一行注册，运行 `pnpm check:all`（隐私扫描 + 架构边界测试 + 单元测试 + 生产构建）全部通过后即可提交。

---

## 6. 标准验证命令速查

- `pnpm fetch:models`：拷贝本地 `.wasm` 并拉取轻量化 `.onnx` 模型到同源静态暂存目录（不入 Git）
- `pnpm dev`：本地启动前端开发服务器
- `pnpm test`：运行 Vitest 单元测试与架构边界测试
- `pnpm build`：TypeScript 严格编译与 Vite 生产打包
- `pnpm check:privacy`：执行公开仓库隐私关键词与大文件扫描
- `pnpm check:all`：一键串联 `check:privacy` + `test` + `build`
- `cd services/ocr-worker && python -m unittest discover -s tests`：运行 Python OCR 单元测试
