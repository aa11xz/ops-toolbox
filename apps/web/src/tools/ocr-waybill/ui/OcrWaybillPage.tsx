import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Download,
  ImagePlus,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Zap,
} from 'lucide-react';
import { downloadBlob } from '../../../platform/excel/excelIo';
import { useToolHandoff } from '../../../platform/handoff/ToolHandoffContext';
import { loadVersionedConfig, saveVersionedConfig } from '../../../platform/storage/versionedStorage';
import { Dropzone } from '../../../platform/ui/Dropzone';
import { GlobalImageDropPaste } from '../../../platform/ui/GlobalImageDropPaste';
import {
  filterDuplicateExactFiles,
  isImageFile,
  readImagesFromSystemClipboard,
} from '../../../platform/ui/imageIntake';
import { useToast } from '../../../platform/ui/ToastContext';
import {
  findDuplicateNumberMap,
  WAYBILL_STATUS_LABELS,
} from '../core/combiner';
import { normalizeTrackingText } from '../core/numberRules';
import type { ModelLoadProgress } from '../engine/onnxOcrEngine';
import {
  buildWaybillExportWorkbook,
  decodeImageFileToRgba,
  generateFocusStripDataUrl,
  isItemConfirmed,
  needsManualReview,
  WaybillWorkerSession,
  type WaybillItem,
} from '../engine/waybillSessionClient';
import {
  createDefaultWaybillConfig,
  migrateWaybillConfig,
  WAYBILL_CONFIG_STORAGE_KEY,
  type RecognitionMode,
  type RulePreset,
  type WaybillToolConfig,
} from '../schema';
import { AdvancedEngineDrawer } from './AdvancedEngineDrawer';
import { ResultList } from './ResultList';
import { ReviewWorkbench, type ReviewScope } from './ReviewWorkbench';

function formatStampWithSeconds(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export default function OcrWaybillPage() {
  const { pushToast } = useToast();
  const { handoffToTool } = useToolHandoff();

  const [config, setConfig] = useState<WaybillToolConfig>(() =>
    loadVersionedConfig(
      WAYBILL_CONFIG_STORAGE_KEY,
      migrateWaybillConfig,
      createDefaultWaybillConfig,
    ),
  );
  const [items, setItems] = useState<WaybillItem[]>([]);
  const [activeTab, setActiveTab] = useState<'review' | 'list'>('list');
  const [reviewScope, setReviewScope] = useState<ReviewScope>('all');
  const [activeInspectId, setActiveInspectId] = useState<string | null>(null);

  const [isRunning, setIsRunning] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [lastExport, setLastExport] = useState<{
    url: string;
    filename: string;
    rowCount: number;
  } | null>(null);
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [modelStatus, setModelStatus] = useState<ModelLoadProgress | null>(null);
  const [ocrWarningBanner, setOcrWarningBanner] = useState<string | null>(null);

  const sessionRef = useRef<WaybillWorkerSession | null>(null);
  const cancelRef = useRef(false);
  const drainingRef = useRef(false);
  const pendingQueueRef = useRef<WaybillItem[]>([]);
  const runDoneCountRef = useRef(0);
  const runTotalCountRef = useRef(0);
  const itemsRef = useRef<WaybillItem[]>([]);
  const configRef = useRef<WaybillToolConfig>(config);
  const lastExportUrlRef = useRef<string | null>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  itemsRef.current = items;
  configRef.current = config;

  useEffect(() => {
    const session = new WaybillWorkerSession((status) => {
      setModelStatus(status);
    });
    sessionRef.current = session;
    return () => {
      cancelRef.current = true;
      pendingQueueRef.current = [];
      session.dispose();
      sessionRef.current = null;
      if (lastExportUrlRef.current) {
        URL.revokeObjectURL(lastExportUrlRef.current);
        lastExportUrlRef.current = null;
      }
    };
  }, []);

  const updateConfig = (patch: Partial<WaybillToolConfig>) => {
    const next: WaybillToolConfig = { ...config, ...patch, schemaVersion: 2 };
    setConfig(next);
    configRef.current = next;
    saveVersionedConfig(WAYBILL_CONFIG_STORAGE_KEY, 2, next);
  };

  const duplicateMap = useMemo(
    () =>
      findDuplicateNumberMap(
        items.map((item) => ({ id: item.id, finalNumber: item.finalNumber })),
      ),
    [items],
  );

  const stats = useMemo(() => {
    let queued = 0;
    let done = 0;
    let autoConfirmed = 0;
    let review = 0;
    let confirmed = 0;
    let duplicateImages = 0;

    for (const item of items) {
      if (item.state === 'queued' || item.state === 'processing') queued++;
      if (item.state === 'done') done++;
      if (isItemConfirmed(item)) {
        confirmed++;
        if (!item.manuallyReviewed) autoConfirmed++;
      }
      if (needsManualReview(item)) review++;
      const norm = normalizeTrackingText(item.finalNumber);
      if (norm && (duplicateMap.get(norm)?.length ?? 0) > 1) duplicateImages++;
    }
    return { total: items.length, queued, done, autoConfirmed, review, confirmed, duplicateImages };
  }, [items, duplicateMap]);

  /**
   * Continuous auto-draining recognition queue:
   * Users can keep Ctrl+V pasting or dragging more WeChat/QQ photos WHILE recognition is already running,
   * and every newly appended image is picked up seamlessly in the same pass!
   */
  const drainQueue = async () => {
    if (drainingRef.current || !sessionRef.current) return;
    if (pendingQueueRef.current.length === 0) return;

    drainingRef.current = true;
    cancelRef.current = false;
    setIsRunning(true);
    setOcrWarningBanner(null);

    const hadDoneBefore = itemsRef.current.some((x) => x.state === 'done');
    runDoneCountRef.current = 0;
    runTotalCountRef.current = pendingQueueRef.current.length;

    let firstReviewId: string | null = null;
    let firstDoneId: string | null = null;
    let reviewHitCount = 0;
    let autoHitCount = 0;

    while (pendingQueueRef.current.length > 0 && !cancelRef.current) {
      const item = pendingQueueRef.current.shift()!;
      const runCfg = configRef.current;

      setBatchProgress({
        done: runDoneCountRef.current,
        total: runTotalCountRef.current,
        currentName: item.fileName,
      });
      setItems((prev) =>
        prev.map((x) => (x.id === item.id ? { ...x, state: 'processing' } : x)),
      );

      const t0 = performance.now();
      try {
        const rgba = await decodeImageFileToRgba(item.file, 1600);
        const workW = rgba.width;
        const workH = rgba.height;
        const { output, ocrWarning } = await sessionRef.current!.recognizeRgba(rgba, {
          mode: runCfg.mode,
          rulePreset: runCfg.rulePreset,
        });
        const stripDataUrl = await generateFocusStripDataUrl(
          item.file,
          output.focusBbox,
          workW,
          workH,
        );
        const elapsed = Math.max(1, Math.round(performance.now() - t0));

        if (ocrWarning) {
          setOcrWarningBanner(ocrWarning);
        }

        const autoNum = output.acceptedNumber || '';
        const needsRev =
          output.status !== 'barcode_verified' && output.status !== 'dual_matched';
        if (!firstDoneId) firstDoneId = item.id;
        if (needsRev) {
          reviewHitCount++;
          if (!firstReviewId) firstReviewId = item.id;
        } else {
          autoHitCount++;
        }

        setItems((prev) =>
          prev.map((x) =>
            x.id === item.id
              ? {
                  ...x,
                  workWidth: workW,
                  workHeight: workH,
                  state: 'done',
                  status: output.status,
                  barcodeValues: output.barcodeValues,
                  barcodeFormats: output.barcodeFormats,
                  ocrCandidates: output.ocrCandidates,
                  acceptedNumber: output.acceptedNumber,
                  suggestedNumber: output.suggestedNumber,
                  finalNumber: autoNum,
                  manuallyReviewed: false,
                  detail: output.detail,
                  usedOcr: output.usedOcr,
                  annotations: output.annotations,
                  focusBbox: output.focusBbox,
                  stripDataUrl,
                  durationMs: elapsed,
                }
              : x,
          ),
        );
      } catch (err) {
        const elapsed = Math.max(1, Math.round(performance.now() - t0));
        const errMsg = err instanceof Error ? err.message : '图片解析异常';
        reviewHitCount++;
        if (!firstReviewId) firstReviewId = item.id;

        setItems((prev) =>
          prev.map((x) =>
            x.id === item.id
              ? {
                  ...x,
                  state: 'done',
                  status: 'error',
                  finalNumber: '',
                  manuallyReviewed: false,
                  detail: `读取或识别失败：${errMsg}`,
                  durationMs: elapsed,
                }
              : x,
          ),
        );
      }

      runDoneCountRef.current += 1;
      setBatchProgress({
        done: runDoneCountRef.current,
        total: runTotalCountRef.current,
        currentName: item.fileName,
      });
    }

    drainingRef.current = false;
    setIsRunning(false);
    setBatchProgress(null);

    if (cancelRef.current) {
      pushToast(
        `已停止识别（已完成 ${runDoneCountRef.current} / ${runTotalCountRef.current} 张）`,
        'info',
      );
      return;
    }

    if (reviewHitCount > 0) {
      // Only auto-switch to review workbench on first batch so subsequent WeChat pastes don't interrupt list browsing
      if (!hadDoneBefore) {
        setReviewScope('review');
        setActiveTab('review');
        if (firstReviewId) setActiveInspectId(firstReviewId);
      }
      pushToast(
        `识别完成：新增 ${autoHitCount} 张绿灯通过，${reviewHitCount} 张待核对`,
        'ok',
      );
    } else if (autoHitCount > 0) {
      if (!hadDoneBefore) {
        setReviewScope('passed');
        setActiveTab('list');
        if (firstDoneId) setActiveInspectId(firstDoneId);
      }
      pushToast(`全部 ${autoHitCount} 张面单已自动识别通过！`, 'ok');
    }
  };

  const enqueueItemsForRecognition = (toRun: WaybillItem[]) => {
    if (toRun.length === 0) return;
    const queuedIds = new Set(pendingQueueRef.current.map((i) => i.id));
    let addedCount = 0;
    for (const item of toRun) {
      if (!queuedIds.has(item.id)) {
        pendingQueueRef.current.push(item);
        queuedIds.add(item.id);
        addedCount++;
      }
    }
    if (drainingRef.current) {
      runTotalCountRef.current += addedCount;
      setBatchProgress((prev) =>
        prev ? { ...prev, total: runTotalCountRef.current } : prev,
      );
    } else {
      void drainQueue();
    }
  };

  const handleAddFiles = (
    files: File[],
    source: 'pick' | 'drop' | 'paste' | 'camera' = 'pick',
  ) => {
    const valid = files.filter(isImageFile);
    if (valid.length === 0) {
      pushToast('请选择 JPG / PNG / WebP 等常见面单图片', 'err');
      return;
    }

    const existingFiles = itemsRef.current.map((i) => i.file);
    const { fresh, skippedCount } = filterDuplicateExactFiles(valid, existingFiles);

    if (fresh.length === 0) {
      pushToast(`这 ${skippedCount} 张图片已在当前列表中，已自动跳过避免重复`, 'info');
      return;
    }

    const added: WaybillItem[] = fresh.map((file, idx) => ({
      id: `wb_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
      file,
      fileName: file.name || `拍照面单_${idx + 1}.jpg`,
      fileSize: file.size,
      workWidth: 0,
      workHeight: 0,
      state: 'queued',
      status: null,
      barcodeValues: [],
      barcodeFormats: [],
      ocrCandidates: [],
      acceptedNumber: null,
      suggestedNumber: null,
      finalNumber: '',
      manuallyReviewed: false,
      detail: '等待识别',
      usedOcr: false,
      annotations: [],
      focusBbox: null,
      durationMs: 0,
    }));

    setItems((prev) => [...prev, ...added]);

    const sourceLabel =
      source === 'paste'
        ? '已从剪贴板粘贴'
        : source === 'drop'
          ? '已拖入'
          : source === 'camera'
            ? '已拍照添加'
            : '已添加';
    const skipNote = skippedCount > 0 ? `（跳过 ${skippedCount} 张完全相同文件）` : '';
    const shouldAuto = source === 'camera' || configRef.current.autoStart;

    pushToast(
      `${sourceLabel} ${added.length} 张面单${skipNote}${shouldAuto ? '，自动开始识别...' : ''}`,
      'ok',
    );

    if (shouldAuto) {
      enqueueItemsForRecognition(added);
    }
  };

  const handlePasteButtonClick = async () => {
    try {
      const files = await readImagesFromSystemClipboard();
      if (files.length === 0) {
        pushToast('剪贴板里当前没有图片——请在微信/QQ 里右键“复制图片”后再点此按钮或按 Ctrl+V', 'info');
        return;
      }
      handleAddFiles(files, 'paste');
    } catch (err) {
      pushToast(
        err instanceof Error
          ? err.message
          : '请直接按键盘 Ctrl+V 粘贴微信/QQ/截图里的图片',
        'info',
      );
    }
  };

  const handleStartQueued = () => {
    const queued = items.filter((i) => i.state === 'queued');
    if (queued.length === 0) {
      pushToast('当前没有待识别的新图片，可点「重新识别全部」或继续粘贴/拖入图片', 'info');
      return;
    }
    enqueueItemsForRecognition(queued);
  };

  const handleRerunAll = () => {
    if (items.length === 0) return;
    pendingQueueRef.current = [];
    const reset = items.map((i) => ({
      ...i,
      state: 'queued' as const,
      status: null,
      manuallyReviewed: false,
      finalNumber: '',
      stripDataUrl: undefined,
    }));
    setItems(reset);
    enqueueItemsForRecognition(reset);
  };

  const handleStop = () => {
    cancelRef.current = true;
    pendingQueueRef.current = [];
    drainingRef.current = false;
    sessionRef.current?.dispose();
    sessionRef.current = new WaybillWorkerSession((status) => setModelStatus(status));
    setItems((prev) =>
      prev.map((i) => (i.state === 'processing' ? { ...i, state: 'queued' } : i)),
    );
    setIsRunning(false);
    setBatchProgress(null);
  };

  const handleClearAll = () => {
    if (isRunning) handleStop();
    pendingQueueRef.current = [];
    setItems([]);
    setActiveInspectId(null);
    setOcrWarningBanner(null);
    if (lastExportUrlRef.current) {
      URL.revokeObjectURL(lastExportUrlRef.current);
      lastExportUrlRef.current = null;
    }
    setLastExport(null);
    pushToast('已彻底清空全部面单图片与识别结果', 'ok');
  };

  const handleConfirmReview = (id: string, trackingNumber: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              finalNumber: trackingNumber,
              manuallyReviewed: true,
            }
          : item,
      ),
    );
    pushToast(`已确认单号：${trackingNumber}`, 'ok');
  };

  const handleSkipReview = (id: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              finalNumber: '',
              manuallyReviewed: true,
            }
          : item,
      ),
    );
    pushToast('已跳过该图片（留空）', 'info');
  };

  const handleRemoveItem = (id: string) => {
    pendingQueueRef.current = pendingQueueRef.current.filter((i) => i.id !== id);
    setItems((prev) => prev.filter((item) => item.id !== id));
    if (activeInspectId === id) setActiveInspectId(null);
  };

  const handleExportExcel = async (deduplicate: boolean) => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const { buffer, rowCount } = await buildWaybillExportWorkbook(items, { deduplicate });
      if (deduplicate && rowCount === 0) {
        pushToast(
          '当前暂无已确认的单号可去重导出——请先在核对台确认待核对项，或改点「导出全量明细」',
          'info',
        );
        return;
      }

      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const suffix = deduplicate ? '去重单号' : '全量明细';
      const filename = `快递单号识别_${suffix}_${formatStampWithSeconds()}.xlsx`;

      if (lastExportUrlRef.current) {
        URL.revokeObjectURL(lastExportUrlRef.current);
        lastExportUrlRef.current = null;
      }

      const url = downloadBlob(blob, filename, { revokeAfterMs: 0 });
      lastExportUrlRef.current = url;
      setLastExport({ url, filename, rowCount });

      pushToast(`已导出 ${rowCount} 条记录（${filename}）`, 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导出 Excel 失败', 'err');
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyNumbers = async () => {
    const uniqueNums = Array.from(
      new Set(
        items
          .filter((i) => isItemConfirmed(i))
          .map((i) => normalizeTrackingText(i.finalNumber))
          .filter(Boolean),
      ),
    );
    if (uniqueNums.length === 0) {
      pushToast('暂无已确认的单号可复制', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(uniqueNums.join('\n'));
      pushToast(`已复制 ${uniqueNums.length} 个去重后的快递单号到剪贴板`, 'ok');
    } catch {
      pushToast('浏览器未授予剪贴板权限，请使用导出 Excel 功能', 'err');
    }
  };

  const handleSendToLogistics = () => {
    const seen = new Set<string>();
    const handoffItems = items
      .filter((i) => isItemConfirmed(i))
      .map((i) => {
        const trackingNumber = normalizeTrackingText(i.finalNumber);
        const statusLabel = i.manuallyReviewed
          ? '已人工确认'
          : i.status
            ? WAYBILL_STATUS_LABELS[i.status]
            : '已确认';
        const source = i.manuallyReviewed
          ? '人工核对'
          : i.status === 'dual_matched'
            ? '条码 + 本地 AI'
            : '一维条码';
        return {
          trackingNumber,
          fileName: i.fileName,
          statusLabel,
          source,
        };
      })
      .filter((x) => {
        if (!x.trackingNumber || seen.has(x.trackingNumber)) return false;
        seen.add(x.trackingNumber);
        return true;
      });

    if (handoffItems.length === 0) {
      pushToast('请先确认至少 1 个快递单号再带入物流对账', 'info');
      return;
    }

    handoffToTool('logistics-reconcile', {
      kind: 'tracking-number-list',
      createdAt: Date.now(),
      batchName: `面单识别单号表_${formatStampWithSeconds()}`,
      items: handoffItems,
    });
  };

  const handlePreloadModel = async () => {
    if (!sessionRef.current) return;
    try {
      await sessionRef.current.preloadOcr();
      pushToast('本地 AI 模型与运行库已永久缓存至本机浏览器，关浏览器不丢失！', 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '模型下载失败，请检查网络或使用离线导入', 'err');
    }
  };

  return (
    <>
      <GlobalImageDropPaste
        title="松开鼠标，批量导入面单图片"
        subtitle="支持从微信 / QQ / 桌面一次多选拖入，或直接拖入整个文件夹（也可随时 Ctrl+V 粘贴）"
        onImages={(files, source) => handleAddFiles(files, source)}
        onEmptyDrop={() =>
          pushToast(
            '未读取到图片文件——在微信/QQ 中右键「复制图片」后直接按 Ctrl+V，或选中图片从文件夹/桌面拖入即可！',
            'info',
          )
        }
      />

      <div className="alert alert-ok">
        <ShieldCheck size={17} style={{ flexShrink: 0, marginTop: 2 }} />
        <div>
          <strong>100% 纯浏览器本地识别 · 0 接口费 · 绝不上传隐私图片：</strong>
          所有快递面单均在当前手机/电脑浏览器内存中识别，自动屏蔽二维码与包装商品条码；导出表格绝不包含收件人手机号与地址。
        </div>
      </div>

      {ocrWarningBanner && (
        <div className="alert alert-warn">
          <div>
            <strong>提示：</strong>
            {ocrWarningBanner}
          </div>
        </div>
      )}

      {/* Step 1: Import & Recognition Controls */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">1. 导入面单照片与识别设置</h2>
            <div className="card-sub">
              支持微信 / QQ 复制后直接 <strong>Ctrl+V</strong> 粘贴、全页面多选拖入图片/整个文件夹，以及手机相册与连拍
            </div>
          </div>
          {items.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={handleClearAll}
            >
              <Trash2 size={14} />
              一键清空全部（{items.length} 张）
            </button>
          )}
        </div>

        <Dropzone
          accept="image/*"
          multiple
          delegateDropToWindow
          title="微信 / QQ / 桌面多选图片或整个文件夹，拖到页面任意位置即可导入"
          subtitle="也可直接按 Ctrl+V 粘贴微信/QQ/截图图片 · 支持 JPG / PNG / WebP（每次建议 200~300 张以内）"
          onFiles={(files) => handleAddFiles(files, 'pick')}
        />

        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            if (list.length > 0) handleAddFiles(list, 'pick');
            e.target.value = '';
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            if (list.length > 0) handleAddFiles(list, 'camera');
            e.target.value = '';
          }}
        />

        <div className="btn-group btn-group-mobile-full" style={{ marginTop: 12 }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handlePasteButtonClick()}
          >
            <ClipboardPaste size={16} />
            粘贴剪贴板图片 (Ctrl+V)
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => galleryInputRef.current?.click()}
          >
            <ImagePlus size={16} />
            从相册 / 文件夹多选图片
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => cameraInputRef.current?.click()}
          >
            <Camera size={16} />
            手机直接拍照并自动识别
          </button>
        </div>

        <div className="shortcut-hint-bar">
          <span>
            <span className="kbd-pill">Ctrl+V</span> 微信/QQ 复制图片随时贴入
          </span>
          <span>·</span>
          <span>
            <span className="kbd-pill">整页拖拽</span> 微信/QQ 多选图片或文件夹直接松手
          </span>
          <span>·</span>
          <span>
            <span className="kbd-pill">← / →</span> 核对台快速翻图
          </span>
          <span>·</span>
          <span>
            <span className="kbd-pill">Enter</span> 确认并跳下一张
          </span>
        </div>

        <div className="form-grid" style={{ marginTop: 14 }}>
          <div>
            <label className="field-label" htmlFor="waybill-mode-select">
              识别速度与核对策略
            </label>
            <select
              id="waybill-mode-select"
              className="select"
              value={config.mode}
              disabled={isRunning}
              onChange={(e) => updateConfig({ mode: e.target.value as RecognitionMode })}
            >
              <option value="smart_cascade">
                智能分层极速模式（推荐：清晰条码秒过，扫不出自动用本地 AI 兜底）
              </option>
              <option value="strict_dual">
                严格双核模式（每张同时跑条码 + 本地 AI 交叉核对，速度较慢）
              </option>
            </select>
          </div>

          <div>
            <label className="field-label" htmlFor="waybill-rule-select">
              快递单号匹配范围（默认自动屏蔽手机号与打印时间）
            </label>
            <select
              id="waybill-rule-select"
              className="select"
              value={config.rulePreset}
              disabled={isRunning}
              onChange={(e) => updateConfig({ rulePreset: e.target.value as RulePreset })}
            >
              <option value="mainstream_cn">
                国内主流快递全兼容（12–15位纯数字 + 顺丰 SF / 圆通 YT / 极兔 JT / 京东 JD / 德邦 DPK）
              </option>
              <option value="strict_digits_12_14">
                仅 12–14 位纯数字（严格模式：中通 / EMS / 邮政，不认字母前缀）
              </option>
            </select>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            marginTop: 14,
          }}
        >
          <label
            htmlFor="waybill-autostart-toggle"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 600,
              color: 'var(--text-primary)',
            }}
          >
            <input
              id="waybill-autostart-toggle"
              type="checkbox"
              checked={config.autoStart}
              onChange={(e) => updateConfig({ autoStart: e.target.checked })}
              style={{ width: 16, height: 16, accentColor: 'var(--primary)' }}
            />
            <Zap size={14} color="var(--primary)" />
            拖入或 Ctrl+V 粘贴图片后自动开始识别（免手动点开始）
          </label>

          <div className="btn-group btn-group-mobile-full">
            {!isRunning ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={stats.queued === 0}
                  onClick={handleStartQueued}
                >
                  <Play size={16} />
                  开始批量识别{stats.queued > 0 ? `（待处理 ${stats.queued} 张）` : ''}
                </button>
                {stats.done > 0 && (
                  <button
                    type="button"
                    className="btn"
                    onClick={handleRerunAll}
                  >
                    <RefreshCw size={15} />
                    用当前规则重新识别全部（{stats.total} 张）
                  </button>
                )}
              </>
            ) : (
              <button type="button" className="btn btn-danger" onClick={handleStop}>
                <Square size={15} />
                停止识别
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Live Progress Bars */}
      {modelStatus && modelStatus.status === 'downloading' && (
        <div className="progress-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13 }}>
            <strong>{modelStatus.message}</strong>
            <span className="mono">{modelStatus.percent}%</span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${modelStatus.percent}%` }} />
          </div>
        </div>
      )}

      {batchProgress && (
        <div className="progress-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13 }}>
            <span>
              正在识别：<strong>{batchProgress.currentName}</strong>
            </span>
            <span className="mono">
              {batchProgress.done} / {batchProgress.total} 张
            </span>
          </div>
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{
                width: `${
                  batchProgress.total > 0
                    ? Math.round((batchProgress.done / batchProgress.total) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Fallback Direct Save Bar */}
      {lastExport && (
        <div className="alert alert-ok" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
            <span>
              最新 Excel 已生成：<strong>{lastExport.filename}</strong>（共 {lastExport.rowCount} 条）
            </span>
          </div>
          <a
            href={lastExport.url}
            download={lastExport.filename}
            className="btn btn-sm btn-success"
            style={{ textDecoration: 'none' }}
          >
            <Download size={14} />
            若浏览器拦截未弹出，点此直接保存
          </a>
        </div>
      )}

      {/* KPI Summary */}
      {items.length > 0 && (
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">本批面单总数</div>
            <div className="kpi-value mono">{stats.total}</div>
            <div className="kpi-note">已完成 {stats.done} 张</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">已确认可用单号</div>
            <div className="kpi-value mono" style={{ color: 'var(--ok-text)' }}>
              {stats.confirmed}
            </div>
            <div className="kpi-note">其中绿灯自动通过 {stats.autoConfirmed} 张</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">待人工快速核对</div>
            <div
              className="kpi-value mono"
              style={{ color: stats.review > 0 ? 'var(--warn-text)' : 'var(--ok-text)' }}
            >
              {stats.review}
            </div>
            <div className="kpi-note">多码拦截 / 纯 AI 识别 / 未识别</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">重复拍摄提醒</div>
            <div
              className="kpi-value mono"
              style={{ color: stats.duplicateImages > 0 ? 'var(--warn-text)' : 'var(--text-muted)' }}
            >
              {stats.duplicateImages}
            </div>
            <div className="kpi-note">
              {duplicateMap.size > 0
                ? `发现 ${duplicateMap.size} 个重复单号，导出可一键去重`
                : '暂未发现重复拍摄单号'}
            </div>
          </div>
        </div>
      )}

      {/* Step 2 & 3: Switch between Review Workbench and Full Result List */}
      {items.length > 0 && (
        <>
          <div className="tabs" role="tablist">
            <button
              type="button"
              className={`tab-btn${activeTab === 'review' ? ' active' : ''}`}
              onClick={() => setActiveTab('review')}
            >
              「左图右改」核对与绿灯抽查台
              {stats.review > 0 && (
                <span className="badge badge-warn" style={{ marginLeft: 6 }}>
                  待核对 {stats.review}
                </span>
              )}
            </button>
            <button
              type="button"
              className={`tab-btn${activeTab === 'list' ? ' active' : ''}`}
              onClick={() => setActiveTab('list')}
            >
              全部结果列表与导出 ({items.length})
            </button>
          </div>

          {activeTab === 'review' ? (
            <ReviewWorkbench
              items={items}
              activeId={activeInspectId}
              scope={reviewScope}
              duplicateMap={duplicateMap}
              isExporting={isExporting}
              onScopeChange={setReviewScope}
              onSelectId={setActiveInspectId}
              onConfirm={handleConfirmReview}
              onSkip={handleSkipReview}
              onExportExcel={(dedup) => void handleExportExcel(dedup)}
            />
          ) : (
            <ResultList
              items={items}
              duplicateMap={duplicateMap}
              isExporting={isExporting}
              onInspect={(id, preferredScope) => {
                setReviewScope(preferredScope);
                setActiveInspectId(id);
                setActiveTab('review');
              }}
              onRemoveItem={handleRemoveItem}
              onExportExcel={(dedup) => void handleExportExcel(dedup)}
              onCopyNumbers={() => void handleCopyNumbers()}
              onSendToLogistics={handleSendToLogistics}
            />
          )}
        </>
      )}

      <AdvancedEngineDrawer
        modelStatus={modelStatus}
        remoteEndpoint={config.remoteEndpoint}
        onRemoteEndpointChange={(url) => updateConfig({ remoteEndpoint: url })}
        onPreloadModel={handlePreloadModel}
        isBusy={isRunning}
      />
    </>
  );
}
