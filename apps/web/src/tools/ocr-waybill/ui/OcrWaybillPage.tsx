import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Download,
  ImagePlus,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { downloadBlob } from '../../../platform/excel/excelIo';
import { useToolHandoff } from '../../../platform/handoff/ToolHandoffContext';
import { loadVersionedConfig, saveVersionedConfig } from '../../../platform/storage/versionedStorage';
import { Dropzone } from '../../../platform/ui/Dropzone';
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
  const lastExportUrlRef = useRef<string | null>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const session = new WaybillWorkerSession((status) => {
      setModelStatus(status);
    });
    sessionRef.current = session;
    return () => {
      cancelRef.current = true;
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

  const runBatchOnItems = async (targetItems: WaybillItem[], runConfig: WaybillToolConfig) => {
    if (targetItems.length === 0 || !sessionRef.current) return;
    cancelRef.current = false;
    setIsRunning(true);
    setOcrWarningBanner(null);

    const total = targetItems.length;
    let processed = 0;
    let firstReviewId: string | null = null;
    let firstDoneId: string | null = null;
    let reviewHitCount = 0;
    let autoHitCount = 0;

    setBatchProgress({ done: 0, total, currentName: targetItems[0].fileName });

    for (const item of targetItems) {
      if (cancelRef.current) break;

      setBatchProgress({ done: processed, total, currentName: item.fileName });
      setItems((prev) =>
        prev.map((x) => (x.id === item.id ? { ...x, state: 'processing' } : x)),
      );

      const t0 = performance.now();
      try {
        const rgba = await decodeImageFileToRgba(item.file, 1600);
        const workW = rgba.width;
        const workH = rgba.height;
        const { output, ocrWarning } = await sessionRef.current.recognizeRgba(rgba, {
          mode: runConfig.mode,
          rulePreset: runConfig.rulePreset,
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

      processed++;
      setBatchProgress({ done: processed, total, currentName: item.fileName });
    }

    setIsRunning(false);
    setBatchProgress(null);

    if (cancelRef.current) {
      pushToast(`已停止识别（已完成 ${processed} / ${total} 张）`, 'info');
    } else if (reviewHitCount > 0) {
      setReviewScope('review');
      setActiveTab('review');
      if (firstReviewId) setActiveInspectId(firstReviewId);
      pushToast(
        `识别完成：${autoHitCount} 张绿灯通过，${reviewHitCount} 张待核对（核对台也可随时切到“仅绿灯已通过”抽查）`,
        'ok',
      );
    } else {
      setReviewScope('passed');
      setActiveTab('list');
      if (firstDoneId) setActiveInspectId(firstDoneId);
      pushToast(`全部 ${autoHitCount} 张面单已自动识别通过，可在列表看小图或点进核对台抽查！`, 'ok');
    }
  };

  const handleAddFiles = (files: File[], autoStart = false) => {
    const valid = files.filter(
      (f) => f.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|bmp|heic)$/i.test(f.name),
    );
    if (valid.length === 0) {
      pushToast('请选择 JPG / PNG / WebP 等常见面单图片', 'err');
      return;
    }

    const added: WaybillItem[] = valid.map((file, idx) => ({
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
    pushToast(`已添加 ${added.length} 张面单图片（仅保留在本机浏览器内存）`, 'ok');

    if (autoStart && !isRunning) {
      void runBatchOnItems(added, config);
    }
  };

  const handleStartQueued = () => {
    const queued = items.filter((i) => i.state === 'queued');
    if (queued.length === 0) {
      pushToast('当前没有待识别的新图片，可点「重新识别全部」或继续添图', 'info');
      return;
    }
    void runBatchOnItems(queued, config);
  };

  const handleRerunAll = () => {
    if (items.length === 0) return;
    const reset = items.map((i) => ({
      ...i,
      state: 'queued' as const,
      status: null,
      manuallyReviewed: false,
      finalNumber: '',
      stripDataUrl: undefined,
    }));
    setItems(reset);
    void runBatchOnItems(reset, config);
  };

  const handleStop = () => {
    cancelRef.current = true;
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

      // Keep Blob URL alive until next export/clear so fallback anchor works 100% reliably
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
              支持电脑一次拖入几十~几百张面单，或手机相册批量多选 / 现场连拍追加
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
          title="拖拽面单图片到这里，或点击从电脑/相册批量选择"
          subtitle="支持 JPG / PNG / WebP · 每次建议 200~300 张以内 · 选完点击下方「开始批量识别」或手机拍照即自动识别"
          onFiles={(files) => handleAddFiles(files, false)}
        />

        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            if (list.length > 0) handleAddFiles(list, false);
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
            if (list.length > 0) handleAddFiles(list, true);
            e.target.value = '';
          }}
        />

        <div className="btn-group btn-group-mobile-full" style={{ marginTop: 12 }}>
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

        <div className="btn-group btn-group-mobile-full" style={{ marginTop: 14 }}>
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

      {/* Fallback Direct Save Bar (100% immune to browser multi-download blockers) */}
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
