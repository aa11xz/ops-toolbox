import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  RotateCcw,
  RotateCw,
  SkipForward,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { WAYBILL_STATUS_LABELS, type BBox } from '../core/combiner';
import { identifyCourierHint, normalizeTrackingText } from '../core/numberRules';
import {
  isItemConfirmed,
  needsManualReview,
  type WaybillItem,
} from '../engine/waybillSessionClient';

export type ReviewScope = 'all' | 'review' | 'passed';

interface ReviewWorkbenchProps {
  items: WaybillItem[];
  activeId: string | null;
  scope: ReviewScope;
  duplicateMap: Map<string, string[]>;
  isExporting: boolean;
  onScopeChange: (scope: ReviewScope) => void;
  onSelectId: (id: string) => void;
  onConfirm: (id: string, trackingNumber: string) => void;
  onSkip: (id: string) => void;
  onExportExcel: (deduplicate: boolean) => void;
}

function drawRotatedAnnotatedImage(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  item: WaybillItem,
  rotationDeg: number,
  showBoxes: boolean,
) {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH) return;

  const swapped = rotationDeg % 180 !== 0;
  const targetMax = 960;
  const scale = Math.min(1, targetMax / Math.max(natW, natH));
  const drawW = Math.max(1, Math.round(natW * scale));
  const drawH = Math.max(1, Math.round(natH * scale));

  canvas.width = swapped ? drawH : drawW;
  canvas.height = swapped ? drawW : drawH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotationDeg * Math.PI) / 180);
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);

  if (showBoxes && item.annotations.length > 0 && item.workWidth > 0 && item.workHeight > 0) {
    const sx = drawW / item.workWidth;
    const sy = drawH / item.workHeight;
    ctx.lineWidth = Math.max(2, Math.round(drawW / 240));
    ctx.font = `bold ${Math.max(13, Math.round(drawW / 44))}px sans-serif`;

    item.annotations.forEach((ann, idx) => {
      const [bx0, by0, bx1, by1] = ann.bbox;
      const rx = bx0 * sx - drawW / 2;
      const ry = by0 * sy - drawH / 2;
      const rw = Math.max(4, (bx1 - bx0) * sx);
      const rh = Math.max(4, (by1 - by0) * sy);

      const isBarcode = ann.kind === 'barcode';
      const stroke = isBarcode ? '#2563EB' : '#D97706';
      const fill = isBarcode ? 'rgba(37, 99, 235, 0.14)' : 'rgba(217, 119, 6, 0.16)';

      ctx.fillStyle = fill;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = stroke;
      ctx.strokeRect(rx, ry, rw, rh);

      const badgeText =
        item.annotations.filter((a) => a.kind === 'barcode').length > 1 && isBarcode
          ? '①②③④⑤⑥⑦⑧'[idx]
            ? `${'①②③④⑤⑥⑦⑧'[idx]} ${ann.label}`
            : ann.label
          : ann.label;
      const textMetrics = ctx.measureText(badgeText);
      const padX = 6;
      const tagH = Math.max(20, Math.round(drawW / 32));
      const tagW = textMetrics.width + padX * 2;
      const tagY = ry - tagH - 3 > -drawH / 2 ? ry - tagH - 3 : ry + 3;

      ctx.fillStyle = stroke;
      ctx.fillRect(rx, tagY, tagW, tagH);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(badgeText, rx + padX, tagY + tagH - 5);
    });
  }
  ctx.restore();
}

function drawFocusZoomCrop(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  bbox: BBox,
  workWidth: number,
  workHeight: number,
) {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH || !workWidth || !workHeight) return;

  const sx = natW / workWidth;
  const sy = natH / workHeight;
  const bw = (bbox[2] - bbox[0]) * sx;
  const bh = (bbox[3] - bbox[1]) * sy;
  const padX = Math.max(28, bw * 0.16);
  const padTop = Math.max(16, bh * 0.35);
  const padBottom = Math.max(36, bh * 0.95);

  const cropX = Math.max(0, Math.floor(bbox[0] * sx - padX));
  const cropY = Math.max(0, Math.floor(bbox[1] * sy - padTop));
  const cropW = Math.min(natW - cropX, Math.ceil(bw + padX * 2));
  const cropH = Math.min(natH - cropY, Math.ceil(bh + padTop + padBottom));
  if (cropW < 10 || cropH < 10) return;

  const targetW = Math.min(680, Math.max(360, cropW));
  const targetH = Math.max(70, Math.min(220, Math.round((targetW * cropH) / cropW)));
  canvas.width = targetW;
  canvas.height = targetH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, targetW, targetH);
}

export function ReviewWorkbench({
  items,
  activeId,
  scope,
  duplicateMap,
  isExporting,
  onScopeChange,
  onSelectId,
  onConfirm,
  onSkip,
  onExportExcel,
}: ReviewWorkbenchProps) {
  const doneItems = useMemo(() => items.filter((item) => item.state === 'done'), [items]);
  const reviewQueue = useMemo(() => doneItems.filter((item) => needsManualReview(item)), [doneItems]);
  const passedQueue = useMemo(() => doneItems.filter((item) => isItemConfirmed(item)), [doneItems]);

  const activeList = useMemo(() => {
    if (scope === 'review') return reviewQueue;
    if (scope === 'passed') return passedQueue;
    return doneItems;
  }, [scope, reviewQueue, passedQueue, doneItems]);

  const currentItem = useMemo(() => {
    if (activeId) {
      const inActive = activeList.find((i) => i.id === activeId);
      if (inActive) return inActive;
    }
    return activeList[0] ?? null;
  }, [activeId, activeList]);

  const [inputValue, setInputValue] = useState('');
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [showBoxes, setShowBoxes] = useState(true);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);

  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const zoomCanvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!currentItem) {
      setInputValue('');
      return;
    }
    setInputValue(currentItem.finalNumber || currentItem.suggestedNumber || '');
    setRotation(0);
    setZoom(1);
  }, [currentItem?.id]);

  useEffect(() => {
    if (!currentItem) {
      setLoadedImg(null);
      return;
    }
    let cancelled = false;
    const url = URL.createObjectURL(currentItem.file);
    const img = new Image();
    img.onload = () => {
      if (!cancelled) setLoadedImg(img);
    };
    img.onerror = () => {
      if (!cancelled) setLoadedImg(null);
    };
    img.src = url;
    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [currentItem?.id, currentItem?.file]);

  useEffect(() => {
    if (!loadedImg || !currentItem) return;
    if (mainCanvasRef.current) {
      drawRotatedAnnotatedImage(mainCanvasRef.current, loadedImg, currentItem, rotation, showBoxes);
    }
    if (zoomCanvasRef.current && currentItem.focusBbox) {
      drawFocusZoomCrop(
        zoomCanvasRef.current,
        loadedImg,
        currentItem.focusBbox,
        currentItem.workWidth,
        currentItem.workHeight,
      );
    }
  }, [loadedImg, currentItem, rotation, showBoxes]);

  const candidateButtons = useMemo(() => {
    if (!currentItem) return [];
    const list: Array<{ value: string; source: 'barcode' | 'ocr'; tag: string }> = [];
    const seen = new Set<string>();
    currentItem.barcodeValues.forEach((val, idx) => {
      if (!seen.has(val)) {
        seen.add(val);
        list.push({
          value: val,
          source: 'barcode',
          tag: currentItem.barcodeValues.length > 1 ? `条码 ${idx + 1}` : '条码解码',
        });
      }
    });
    currentItem.ocrCandidates.forEach((cand) => {
      if (!seen.has(cand.value)) {
        seen.add(cand.value);
        const pct = cand.confidence !== null ? ` ${Math.round(cand.confidence * 100)}%` : '';
        list.push({
          value: cand.value,
          source: 'ocr',
          tag: `AI 识别${pct}`,
        });
      }
    });
    return list;
  }, [currentItem]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!currentItem) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') {
        const idx = activeList.findIndex((i) => i.id === currentItem.id);
        if (idx > 0) {
          e.preventDefault();
          onSelectId(activeList[idx - 1].id);
        }
        return;
      }
      if (e.key === 'ArrowRight') {
        const idx = activeList.findIndex((i) => i.id === currentItem.id);
        if (idx >= 0 && idx + 1 < activeList.length) {
          e.preventDefault();
          onSelectId(activeList[idx + 1].id);
        }
        return;
      }
      const num = Number(e.key);
      if (num >= 1 && num <= candidateButtons.length) {
        e.preventDefault();
        setInputValue(candidateButtons[num - 1].value);
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [currentItem, candidateButtons, activeList, onSelectId]);

  const switchScope = (nextScope: ReviewScope) => {
    onScopeChange(nextScope);
    const nextList =
      nextScope === 'review' ? reviewQueue : nextScope === 'passed' ? passedQueue : doneItems;
    if (nextList.length > 0) {
      onSelectId(nextList[0].id);
    }
  };

  if (doneItems.length === 0) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: '28px 16px' }}>
        <div className="card-sub">还没有已识别的面单图片。请先在上方导入面单并开始识别。</div>
      </div>
    );
  }

  const navIdx = currentItem ? activeList.findIndex((i) => i.id === currentItem.id) : -1;

  const advanceInCurrentScope = (currentId: string) => {
    if (scope === 'review') {
      const remaining = reviewQueue.filter((i) => i.id !== currentId);
      if (remaining.length > 0) {
        onSelectId(remaining[0].id);
      }
      return;
    }
    const idx = activeList.findIndex((i) => i.id === currentId);
    if (idx >= 0 && idx + 1 < activeList.length) {
      onSelectId(activeList[idx + 1].id);
    }
  };

  const normalizedInput = normalizeTrackingText(inputValue);
  const courierHint = identifyCourierHint(normalizedInput);
  const dupIds = normalizedInput ? duplicateMap.get(normalizedInput) : undefined;
  const hasOtherDuplicate = Boolean(
    currentItem && dupIds && dupIds.some((id) => id !== currentItem.id),
  );

  const handleConfirmCurrent = () => {
    if (!currentItem) return;
    onConfirm(currentItem.id, normalizedInput);
    advanceInCurrentScope(currentItem.id);
  };

  const handleSkipCurrent = () => {
    if (!currentItem) return;
    onSkip(currentItem.id);
    advanceInCurrentScope(currentItem.id);
  };

  const isGreenItem = currentItem ? isItemConfirmed(currentItem) : false;

  const statusLabel = !currentItem
    ? ''
    : currentItem.manuallyReviewed
      ? currentItem.finalNumber
        ? '已人工确认'
        : '已跳过留空'
      : currentItem.status
        ? WAYBILL_STATUS_LABELS[currentItem.status]
        : '待处理';

  const statusTone = !currentItem
    ? 'neutral'
    : currentItem.manuallyReviewed ||
        currentItem.status === 'barcode_verified' ||
        currentItem.status === 'dual_matched'
      ? 'ok'
      : currentItem.status === 'not_found' || currentItem.status === 'error'
        ? 'err'
        : 'warn';

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            「左图右改」面单核对与绿灯抽查台
            <span className={`badge badge-${reviewQueue.length > 0 ? 'warn' : 'ok'}`}>
              {reviewQueue.length > 0
                ? `待核对：${reviewQueue.length} 张`
                : '待核对已清零'}
            </span>
          </h2>
          <div className="card-sub">
            {currentItem
              ? `正在查看：${currentItem.fileName}（当前筛选第 ${navIdx + 1} / ${activeList.length} 张）`
              : '当前筛选下没有面单，可切换上方范围查看全部或绿灯通过面单'}
          </div>
        </div>

        <div className="btn-group">
          <button
            type="button"
            className="btn btn-sm"
            disabled={navIdx <= 0}
            onClick={() => navIdx > 0 && onSelectId(activeList[navIdx - 1].id)}
          >
            <ChevronLeft size={15} />
            上一张
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={navIdx < 0 || navIdx >= activeList.length - 1}
            onClick={() =>
              navIdx >= 0 && navIdx + 1 < activeList.length && onSelectId(activeList[navIdx + 1].id)
            }
          >
            下一张
            <ChevronRight size={15} />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-success"
            disabled={isExporting || items.length === 0}
            onClick={() => onExportExcel(true)}
          >
            <Download size={14} />
            {isExporting ? '导出中...' : '导出 Excel'}
          </button>
        </div>
      </div>

      {/* 3-Way Scope Switcher so users can freely inspect GREEN passed items too! */}
      <div className="filter-pills" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className={`pill${scope === 'all' ? ' active' : ''}`}
          onClick={() => switchScope('all')}
        >
          全部面单 ({doneItems.length})
        </button>
        <button
          type="button"
          className={`pill${scope === 'review' ? ' active' : ''}`}
          onClick={() => switchScope('review')}
        >
          仅待核对 ({reviewQueue.length})
        </button>
        <button
          type="button"
          className={`pill${scope === 'passed' ? ' active' : ''}`}
          onClick={() => switchScope('passed')}
        >
          仅绿灯已通过 · 逐张抽查 ({passedQueue.length})
        </button>
      </div>

      {!currentItem ? (
        <div className="alert alert-ok" style={{ marginBottom: 0 }}>
          <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span>
              <strong>待核对队列已全部清零！</strong>
              你可以切换到「仅绿灯已通过」逐张抽查系统自动识别的面单，或直接导出 Excel。
            </span>
            {passedQueue.length > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => switchScope('passed')}
              >
                去逐张抽查绿灯面单 ({passedQueue.length})
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="ocr-split">
          {/* Left: Real Waybill Photo + Zoomed Number Strip */}
          <div className="waybill-canvas">
            <div className="waybill-toolbar">
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => setRotation((r) => (r + 270) % 360)}
                title="向左旋转 90°"
              >
                <RotateCcw size={14} />
                左转
              </button>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                title="向右旋转 90°"
              >
                <RotateCw size={14} />
                右转
              </button>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.35).toFixed(2))))}
              >
                <ZoomIn size={14} />
                放大
              </button>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => setZoom((z) => Math.max(1, Number((z - 0.35).toFixed(2))))}
                disabled={zoom <= 1}
              >
                <ZoomOut size={14} />
                还原
              </button>
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => setShowBoxes((v) => !v)}
              >
                {showBoxes ? <EyeOff size={14} /> : <Eye size={14} />}
                {showBoxes ? '隐藏标框' : '显示标框'}
              </button>
            </div>

            {currentItem.focusBbox && (
              <div className="waybill-zoom-strip">
                <div className="waybill-zoom-label">单号区域局部放大（一眼核对数字）</div>
                <canvas ref={zoomCanvasRef} className="waybill-zoom-canvas" />
              </div>
            )}

            <div className="waybill-viewport">
              <canvas
                ref={mainCanvasRef}
                className="waybill-main-canvas"
                style={{ width: `${Math.round(zoom * 100)}%` }}
              />
            </div>

            <div className="waybill-legend">
              <span>
                <i style={{ background: '#2563EB' }} /> 蓝色框：一维条码区
              </span>
              <span>
                <i style={{ background: '#D97706' }} /> 橙色框：本地 AI 识别数字行
              </span>
            </div>
          </div>

          {/* Right: Candidate Buttons + Input + Confirm */}
          <div className="waybill-review-panel">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className={`badge badge-${statusTone}`}>{statusLabel}</span>
              {courierHint && <span className="badge badge-info">{courierHint}</span>}
              {currentItem.barcodeFormats.length > 0 && (
                <span className="badge badge-neutral">
                  码制：{currentItem.barcodeFormats.join(' / ')}
                </span>
              )}
            </div>

            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{currentItem.detail}</div>

            {candidateButtons.length > 0 && (
              <div>
                <div className="field-label">
                  识别到的候选单号（点击直接填入，或按键盘数字键 1 / 2 秒选）：
                </div>
                <div className="candidate-list">
                  {candidateButtons.map((cand, idx) => {
                    const isSelected = normalizedInput === cand.value;
                    return (
                      <button
                        key={cand.value}
                        type="button"
                        className={`candidate-btn${isSelected ? ' active' : ''}`}
                        onClick={() => {
                          setInputValue(cand.value);
                          inputRef.current?.focus();
                        }}
                      >
                        <span className="candidate-idx">{idx + 1}</span>
                        <span className="mono candidate-val">{cand.value}</span>
                        <span
                          className={`badge badge-${cand.source === 'barcode' ? 'info' : 'warn'}`}
                        >
                          {cand.tag}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <label className="field-label" htmlFor="waybill-confirm-input">
                {isGreenItem
                  ? '当前绿灯通过单号（若抽查发现有误可直接改写并保存，按回车看下一张）'
                  : '最终确认单号（可直接修改，按回车键自动确认并跳下一张）'}
              </label>
              <input
                ref={inputRef}
                id="waybill-confirm-input"
                className="input mono"
                style={{ fontSize: 16, fontWeight: 700, letterSpacing: '0.04em' }}
                placeholder="请输入或点选快递单号..."
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleConfirmCurrent();
                  }
                }}
              />
            </div>

            {hasOtherDuplicate && (
              <div className="alert alert-warn" style={{ marginBottom: 0 }}>
                <div>
                  <strong>重复单号提醒：</strong>
                  当前批次里已有其他照片也是这个单号（共 {dupIds?.length} 张），可能是同一包裹重复拍照，导出时可一键去重。
                </div>
              </div>
            )}

            <div className="btn-group btn-group-mobile-full">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!normalizedInput}
                onClick={handleConfirmCurrent}
              >
                <CheckCircle2 size={16} />
                {isGreenItem ? '无误 / 保存修改并看下一张' : '确认采用并看下一张'}
              </button>
              <button type="button" className="btn" onClick={handleSkipCurrent}>
                <SkipForward size={16} />
                这张跳过留空
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
