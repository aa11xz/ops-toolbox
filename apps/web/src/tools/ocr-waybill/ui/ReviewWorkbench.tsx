import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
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
import { needsManualReview, type WaybillItem } from '../engine/waybillSessionClient';

interface ReviewWorkbenchProps {
  items: WaybillItem[];
  activeId: string | null;
  duplicateMap: Map<string, string[]>;
  onSelectId: (id: string) => void;
  onConfirm: (id: string, trackingNumber: string) => void;
  onSkip: (id: string) => void;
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
          ? `①②③④⑤⑥⑦⑧`[idx]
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
  const padY = Math.max(24, bh * 0.45);

  const cropX = Math.max(0, Math.floor(bbox[0] * sx - padX));
  const cropY = Math.max(0, Math.floor(bbox[1] * sy - padY));
  const cropW = Math.min(natW - cropX, Math.ceil(bw + padX * 2));
  const cropH = Math.min(natH - cropY, Math.ceil(bh + padY * 2));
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
  duplicateMap,
  onSelectId,
  onConfirm,
  onSkip,
}: ReviewWorkbenchProps) {
  const reviewQueue = useMemo(() => items.filter((item) => needsManualReview(item)), [items]);
  const doneItems = useMemo(() => items.filter((item) => item.state === 'done'), [items]);

  const currentItem = useMemo(() => {
    if (activeId) {
      const found = doneItems.find((i) => i.id === activeId);
      if (found) return found;
    }
    return reviewQueue[0] ?? doneItems[0] ?? null;
  }, [activeId, doneItems, reviewQueue]);

  const [inputValue, setInputValue] = useState('');
  const [rotation, setRotation] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [showBoxes, setShowBoxes] = useState(true);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);

  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const zoomCanvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Sync input and reset view when switching to another photo
  useEffect(() => {
    if (!currentItem) {
      setInputValue('');
      return;
    }
    setInputValue(currentItem.finalNumber || currentItem.suggestedNumber || '');
    setRotation(0);
    setZoom(1);
  }, [currentItem?.id]);

  // Load current File as an HTMLImageElement and immediately revoke ObjectURL on cleanup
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

  // Redraw full annotated image + zoomed number strip whenever image/rotation/boxes change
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

  // Build deduplicated candidate buttons (barcodes first, then OCR candidates)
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

  // Keyboard shortcuts 1/2/3 for candidate selection when not typing in input
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!currentItem) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const num = Number(e.key);
      if (num >= 1 && num <= candidateButtons.length) {
        e.preventDefault();
        setInputValue(candidateButtons[num - 1].value);
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [currentItem, candidateButtons]);

  if (!currentItem) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: '28px 16px' }}>
        <div className="card-sub">还没有已识别的面单图片。请先在上方导入面单并开始识别。</div>
      </div>
    );
  }

  const normalizedInput = normalizeTrackingText(inputValue);
  const courierHint = identifyCourierHint(normalizedInput);
  const dupIds = normalizedInput ? duplicateMap.get(normalizedInput) : undefined;
  const hasOtherDuplicate = Boolean(
    dupIds && dupIds.some((id) => id !== currentItem.id),
  );

  const navList = reviewQueue.length > 0 && needsManualReview(currentItem) ? reviewQueue : doneItems;
  const navIdx = navList.findIndex((i) => i.id === currentItem.id);

  const jumpToNextAfterAction = (excludeId: string) => {
    const remaining = reviewQueue.filter((i) => i.id !== excludeId);
    if (remaining.length > 0) {
      onSelectId(remaining[0].id);
      return;
    }
    const allIdx = doneItems.findIndex((i) => i.id === excludeId);
    if (allIdx >= 0 && allIdx + 1 < doneItems.length) {
      onSelectId(doneItems[allIdx + 1].id);
    }
  };

  const handleConfirmCurrent = () => {
    onConfirm(currentItem.id, normalizedInput);
    jumpToNextAfterAction(currentItem.id);
  };

  const handleSkipCurrent = () => {
    onSkip(currentItem.id);
    jumpToNextAfterAction(currentItem.id);
  };

  const statusLabel = currentItem.manuallyReviewed
    ? currentItem.finalNumber
      ? '已人工确认'
      : '已跳过留空'
    : currentItem.status
      ? WAYBILL_STATUS_LABELS[currentItem.status]
      : '待处理';

  const statusTone =
    currentItem.manuallyReviewed ||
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
            「左图右改」面单核对台
            <span className={`badge badge-${reviewQueue.length > 0 ? 'warn' : 'ok'}`}>
              {reviewQueue.length > 0
                ? `剩余待核对：${reviewQueue.length} 张`
                : '全部待核对项已清零'}
            </span>
          </h2>
          <div className="card-sub">
            正在查看：<strong>{currentItem.fileName}</strong>
            {navIdx >= 0 ? `（当前队列第 ${navIdx + 1} / ${navList.length} 张）` : ''}
          </div>
        </div>

        <div className="btn-group">
          <button
            className="btn btn-sm"
            disabled={navIdx <= 0}
            onClick={() => navIdx > 0 && onSelectId(navList[navIdx - 1].id)}
          >
            <ChevronLeft size={15} />
            上一张
          </button>
          <button
            className="btn btn-sm"
            disabled={navIdx < 0 || navIdx >= navList.length - 1}
            onClick={() =>
              navIdx >= 0 && navIdx + 1 < navList.length && onSelectId(navList[navIdx + 1].id)
            }
          >
            下一张
            <ChevronRight size={15} />
          </button>
        </div>
      </div>

      {reviewQueue.length === 0 && (
        <div className="alert alert-ok">
          <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>所有待复核面单已处理完毕！</strong>
            你可以随时在下方列表点击任意一张面单继续抽查，或直接导出 Excel / 一键带入物流对账。
          </div>
        </div>
      )}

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
              最终确认单号（可直接修改，按回车键自动确认并跳下一张）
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
              确认采用并看下一张
            </button>
            <button type="button" className="btn" onClick={handleSkipCurrent}>
              <SkipForward size={16} />
              这张跳过留空
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
