# 系统架构与扩展指南 (`ARCHITECTURE.md`)

本文档面向参与阶段 2 开发与长期扩展的工程师及 AI Agent，说明 `ops-toolbox` 的分层设计、插件契约、Worker 调度模型、大表性能优化方案与自动化护栏。

---

## 1. 分层架构总览

```text
+-------------------------------------------------------------------+
|  apps/web/src/platform/layout (Shell, Sidebar, Topbar, Toast)     |
+-------------------------------------------------------------------+
                                  |  读取元数据与懒加载入口
                                  v
+-------------------------------------------------------------------+
|  apps/web/src/platform/registry (ToolManifest / ToolPlugin 注册表) |
+-------------------------------------------------------------------+
          |                       |                       |
          v                       v                       v
+-------------------+   +-------------------+   +-------------------+
| tools/            |   | tools/            |   | tools/            |
| logistics-reconcile   | invoice-pdf       |   | image-to-pdf      |
| (ui + worker +    |   | (ui + worker +    |   | (ui + worker +    |
|  core + schema)   |   |  core + schema)   |   |  core + schema)   |
+-------------------+   +-------------------+   +-------------------+
          |                       |                       |
          +-----------+-----------+-----------+-----------+
                      |                       |
                      v                       v
+---------------------------------+   +-----------------------------+
| platform/execution              |   | platform/excel & storage    |
| (BrowserWorkerProvider /        |   | (全文本读取, 19位单号保护,   |
|  RemoteHttpProvider [Phase 2])  |   |  样式导出, schemaVersion)   |
+---------------------------------+   +-----------------------------+
                                                  :
                                      (二期可选 HTTP 调用)
                                                  v
                                      +-----------------------------+
                                      | services/ocr-worker         |
                                      | (Python PaddleOCR + ZXing)  |
                                      +-----------------------------+
```

---

## 2. 核心平台契约（TypeScript 接口设计）

### 2.1 插件清单契约 (`platform/registry/types.ts`)

```ts
export type ToolCategory = 'data' | 'document' | 'ai-ocr';
export type ToolStatus = 'active' | 'beta' | 'planned';
export type ExecutionMode = 'browser-worker' | 'remote-http' | 'hybrid';

export interface ToolManifest {
  id: string;                     // 唯一标识，如 'logistics-reconcile'
  name: string;                   // 侧边栏展示名称
  shortDesc: string;              // 一句话说明
  category: ToolCategory;
  status: ToolStatus;             // 'planned' 在侧边栏自动展示“二期”徽标
  executionMode: ExecutionMode;
  order: number;                  // 导航排序权重
  privacyBadge: string;           // 如 '本地计算 · 不上传' 或 '需连接本地 OCR 服务'
}

export interface ToolPlugin {
  manifest: ToolManifest;
  loadComponent: () => Promise<{ default: React.ComponentType }>; // 按需代码分割
}
```

### 2.2 统一任务执行与进度契约 (`platform/execution/types.ts`)

为了使一期纯本地 Web Worker 与二期远程 FastAPI OCR 服务对 UI 层透明，所有耗时操作均通过统一事件流上报状态：

```ts
export type TaskPhase =
  | 'queued'
  | 'reading'
  | 'processing'
  | 'exporting'
  | 'completed'
  | 'failed';

export interface TaskProgressEvent {
  phase: TaskPhase;
  percent: number;        // 0 - 100
  message: string;
  detail?: string;
}

export interface ExecutionProvider<TInput, TOutput> {
  readonly mode: 'browser-worker' | 'remote-http';
  run(
    input: TInput,
    onProgress: (event: TaskProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<TOutput>;
}
```

### 2.3 版本化配置契约 (`platform/storage/types.ts`)

```ts
export interface VersionedConfig<TData> {
  schemaVersion: number;
  updatedAt: string;
  data: TData;
}

export type ConfigMigrator<TData> = (raw: unknown) => VersionedConfig<TData>;
```

- 物流插件兼容旧版无 `schemaVersion` 的 `merge_config.json`：当 `migrator` 检测到对象含 `tables` 与 `merge` 且无 `schemaVersion` 时，自动升级包装为 `schemaVersion: 2`。

---

## 3. 浏览器大表性能与精度保障方案

面对 2.8 万行 × 36 列及以上的 Excel 文件，阶段 2 实现严格遵循以下工程规范：

1. **读表防科学计数法（19 位单号/订单号保护）**：
   - 使用 `xlsx`（SheetJS）以 `raw: false, defval: ''` 或单元格文本格式化模式读取所有列为标准字符串；
   - `keyOf()` 仅清理全角空格、首尾空白与数值尾部 `.0`，绝不对超长数字做 `Number()` 强转（JS `Number.MAX_SAFE_INTEGER` 仅为 16 位，强转会直接损坏 19 位订单号）。
2. **计算全在 Web Worker 中完成**：
   - 使用 `Map<string, Row[]>` 构建 O(1) 主键哈希索引，避免嵌套循环造成的 O(N²) 卡顿；
   - 文件 `ArrayBuffer` 通过 `postMessage(..., [buffer])` 零拷贝（Transferable）在主线程与 Worker 之间传递。
3. **写表样式分层与大表降级优化**：
   - 使用 `exceljs` 生成真正带冻结首行（`views: [{ state: 'frozen', ySplit: 1 }]`）、自动筛选（`autoFilter`）、表头填充、自适应列宽的 `.xlsx`；
   - 延续原 `core_engine.py` 的 `is_large` 策略：超过 3,000 行的数据 Sheet（如 `2合1_主表`、`2合1_明细表`、`合并结果`）仅设置表头样式、列宽、冻结与筛选，跳过逐数据行边框/字体对象创建，防止浏览器内存膨胀与导出超时。

---

## 4. `pdfjs-dist` 与 GitHub Pages 子路径部署注意要点

- 部署路径为 `https://aa11xz.github.io/ops-toolbox/`，因此 `apps/web/vite.config.ts` 必须设置 `base: process.env.VITE_BASE_PATH ?? '/ops-toolbox/'`。
- `pdfjs-dist` 的 worker 文件与 CMap/标准字体资源必须由 Vite 正确打包到 `dist/assets/` 并使用相对 `import.meta.env.BASE_URL` 路径引用，严禁硬编码根路径 `/pdf.worker.mjs` 或引用不可靠的海外 CDN（保障国内网络打开可用）。

---

## 5. 二期纯浏览器 OCR 引擎与跨模块流转（v2.0 已落地）

1. **浏览器端双层推理 (`tools/ocr-waybill/worker.ts`)**：
   - 常驻 Web Worker 会话：一次初始化 `zxing-wasm` 与 `onnxruntime-web/wasm`（`numThreads = 1`，无需 COOP/COEP），流式逐张处理 200~300 张面单，工作图封顶 1600px 防止移动端内存溢出；
   - 纯 TypeScript 实现 DBNet 连通域后处理与 CTC 解码（零 `opencv.js` 依赖），模型与 WASM 由 `scripts/fetch-ocr-models.mjs` 在构建期打入同源静态目录（不进 Git 历史），客户端通过 `Cache Storage` 持久化缓存。
2. **跨模块零耦合内存流转 (`platform/handoff/ToolHandoffContext.tsx`)**：
   - `ocr-waybill` 将确认后的单号列表通过纯内存 Context 移交至 `logistics-reconcile`，目标插件动态生成内存 `.xlsx` 并挂载为表 C，彻底不违反“插件间禁止互相 import”不变量，且绝不写入 `localStorage`。
3. **三期远程/本地重型 OCR 协议预留 (`services/ocr-worker/api/`)**：
   - 若未来需接入本地显卡机器或云端视觉大模型（含 B3 全中文可搜索 PDF），继续沿用统一 REST 契约：

| 接口 | 方法 | 用途 |
| :--- | :--- | :--- |
| `/health` | `GET` | 返回服务状态、PaddleOCR 是否就绪、当前设备（`gpu:0` / `cpu`）与模型校验结果 |
| `/api/v1/waybill/recognize` | `POST` (`multipart/form-data`) | 接收单张或多张面单图片，返回 ZXing 条码候选、PaddleOCR 候选、高亮坐标框与推荐状态 |
| `/api/v1/pdf/searchable` | `POST` (`multipart/form-data`) | 接收图片与排版参数，返回写入不可见中文文字层的可搜索 PDF 二进制流 |

---

## 6. 自动化质量与安全护栏

1. **架构边界测试 (`apps/web/src/__tests__/architecture.test.ts`)**：
   - 静态扫描 `src/tools/*` 与 `src/platform/*` 的源码 import 关系，校验跨插件隔离、纯计算核无 React/DOM、单向依赖三条不变量。
2. **隐私与大文件扫描 (`scripts/check-privacy.mjs`)**：
   - 扫描仓库全量 tracked/待提交文本与文件列表：拦截本机绝对路径特征、真实手机号正则（测试虚构号段白名单除外）、业务 `.xlsx`、以及大于 5MB 的二进制权重文件。
3. **CI/CD 双工作流**：
   - `.github/workflows/ci.yml`：每次 PR / push 运行 `pnpm check:all` 与 Python 单元测试；
   - `.github/workflows/deploy-pages.yml`：push 到 `main` 且通过检查后，自动构建 `apps/web/dist` 并通过 `actions/deploy-pages` 发布至 GitHub Pages。
