import { writeStyledWorkbook } from '../../../platform/excel/excelIo';
import {
  WAYBILL_STATUS_LABELS,
  type BBox,
  type HighlightAnnotation,
  type OcrCandidate,
  type RecognitionOutput,
  type WaybillStatus,
} from '../core/combiner';
import { identifyCourierHint, normalizeTrackingText } from '../core/numberRules';
import type { RecognitionMode, RulePreset } from '../schema';
import type { ModelLoadProgress } from './onnxOcrEngine';
import type { WaybillWorkerResponse } from '../worker';

export interface WaybillItem {
  id: string;
  file: File;
  fileName: string;
  fileSize: number;
  workWidth: number;
  workHeight: number;
  state: 'queued' | 'processing' | 'done';
  status: WaybillStatus | null;
  barcodeValues: string[];
  barcodeFormats: string[];
  ocrCandidates: OcrCandidate[];
  acceptedNumber: string | null;
  suggestedNumber: string | null;
  /** User-confirmed or auto-accepted final tracking number. */
  finalNumber: string;
  /** True once user explicitly reviewed/confirmed (or skipped) an item. */
  manuallyReviewed: boolean;
  detail: string;
  usedOcr: boolean;
  annotations: HighlightAnnotation[];
  focusBbox: BBox | null;
  /** Compact ~3-5KB JPEG crop of the barcode/tracking number region for fast list spot-checking. */
  stripDataUrl?: string;
  durationMs: number;
}

export function needsManualReview(item: WaybillItem): boolean {
  if (item.state !== 'done') return false;
  if (item.manuallyReviewed) return false;
  if (item.status === 'barcode_verified' || item.status === 'dual_matched') {
    return false;
  }
  return true;
}

export function isItemConfirmed(item: WaybillItem): boolean {
  if (item.state !== 'done') return false;
  if (!normalizeTrackingText(item.finalNumber)) return false;
  return !needsManualReview(item);
}

/**
 * Decode an uploaded image File into a bounded working RGBA buffer on main thread,
 * capping max long side at 1600px to keep mobile RAM safe even for 200-300 photos.
 */
export async function decodeImageFileToRgba(
  file: File,
  maxLongSide = 1600,
): Promise<{ buffer: ArrayBuffer; width: number; height: number }> {
  let width = 0;
  let height = 0;
  let drawSource: CanvasImageSource;
  let cleanup: () => void = () => {};

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    width = bitmap.width;
    height = bitmap.height;
    drawSource = bitmap;
    cleanup = () => bitmap.close();
  } else {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('无法解码图片格式'));
        el.src = url;
      });
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      drawSource = img;
      cleanup = () => URL.revokeObjectURL(url);
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }

  try {
    const longSide = Math.max(width, height);
    const scale = longSide > maxLongSide ? maxLongSide / longSide : 1;
    const outW = Math.max(1, Math.round(width * scale));
    const outH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('浏览器不支持 Canvas 2D 图像处理');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(drawSource, 0, 0, outW, outH);
    const imageData = ctx.getImageData(0, 0, outW, outH);

    canvas.width = 0;
    canvas.height = 0;

    return {
      buffer: imageData.data.buffer,
      width: outW,
      height: outH,
    };
  } finally {
    cleanup();
  }
}

/**
 * Generate a lightweight (~3-5KB) JPEG crop around the tracking number/barcode area
 * so users can visually audit green auto-passed numbers directly inside the result table.
 */
export async function generateFocusStripDataUrl(
  file: File,
  focusBbox: BBox | null,
  workWidth: number,
  workHeight: number,
): Promise<string | undefined> {
  if (typeof document === 'undefined') return undefined;

  let natW = 0;
  let natH = 0;
  let source: CanvasImageSource;
  let cleanup = () => {};

  try {
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(file);
      natW = bmp.width;
      natH = bmp.height;
      source = bmp;
      cleanup = () => bmp.close();
    } else {
      const url = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('decode failed'));
        el.src = url;
      });
      natW = img.naturalWidth || img.width;
      natH = img.naturalHeight || img.height;
      source = img;
      cleanup = () => URL.revokeObjectURL(url);
    }

    let cropX = 0;
    let cropY = 0;
    let cropW = natW;
    let cropH = natH;

    if (focusBbox && workWidth > 0 && workHeight > 0) {
      const sx = natW / workWidth;
      const sy = natH / workHeight;
      const bw = Math.max(20, (focusBbox[2] - focusBbox[0]) * sx);
      const bh = Math.max(16, (focusBbox[3] - focusBbox[1]) * sy);
      // Include space right below barcode where human-readable digits are printed
      const padX = Math.max(24, bw * 0.14);
      const padTop = Math.max(12, bh * 0.25);
      const padBottom = Math.max(28, bh * 0.85);

      cropX = Math.max(0, Math.floor(focusBbox[0] * sx - padX));
      cropY = Math.max(0, Math.floor(focusBbox[1] * sy - padTop));
      cropW = Math.min(natW - cropX, Math.ceil(bw + padX * 2));
      cropH = Math.min(natH - cropY, Math.ceil(bh + padTop + padBottom));
    }

    const maxW = 280;
    const maxH = 68;
    const scale = Math.min(maxW / Math.max(1, cropW), maxH / Math.max(1, cropH), 1);
    const outW = Math.max(40, Math.round(cropW * scale));
    const outH = Math.max(24, Math.round(cropH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(source, cropX, cropY, cropW, cropH, 0, 0, outW, outH);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    canvas.width = 0;
    canvas.height = 0;
    return dataUrl;
  } catch {
    return undefined;
  } finally {
    cleanup();
  }
}

export function resolveAppBaseUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  if (typeof window === 'undefined') return base;
  return new URL(base, window.location.href).href;
}

/**
 * Persistent Web Worker session manager for batch waybill recognition.
 * Loads WASM / ONNX models once and reuses them across all images in the batch.
 */
export class WaybillWorkerSession {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (reason: Error) => void;
    }
  >();
  private onModelStatus?: (event: ModelLoadProgress) => void;

  constructor(onModelStatus?: (event: ModelLoadProgress) => void) {
    this.onModelStatus = onModelStatus;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('../worker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (e: MessageEvent<WaybillWorkerResponse>) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'modelStatus') {
        this.onModelStatus?.(msg.event);
        return;
      }
      const entry = this.pending.get(msg.requestId);
      if (!entry) return;
      this.pending.delete(msg.requestId);

      if (msg.type === 'result') {
        entry.resolve({ output: msg.output, ocrWarning: msg.ocrWarning });
      } else if (msg.type === 'preloadDone') {
        if (msg.ok) entry.resolve(true);
        else entry.reject(new Error(msg.error || '本地 AI 模型预加载失败'));
      } else if (msg.type === 'error') {
        entry.reject(new Error(msg.error));
      }
    };

    worker.onerror = (err) => {
      const error = new Error(err.message || '本地识别后台线程异常');
      for (const entry of this.pending.values()) {
        entry.reject(error);
      }
      this.pending.clear();
      this.worker = null;
    };

    this.worker = worker;
    return worker;
  }

  preloadOcr(): Promise<boolean> {
    const worker = this.ensureWorker();
    const requestId = `preload_${++this.seq}_${Date.now()}`;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      worker.postMessage({
        type: 'preloadOcr',
        requestId,
        baseUrl: resolveAppBaseUrl(),
      });
    });
  }

  recognizeRgba(
    image: { buffer: ArrayBuffer; width: number; height: number },
    config: { mode: RecognitionMode; rulePreset: RulePreset },
  ): Promise<{ output: RecognitionOutput; ocrWarning?: string }> {
    const worker = this.ensureWorker();
    const requestId = `rec_${++this.seq}_${Date.now()}`;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      worker.postMessage(
        {
          type: 'recognize',
          requestId,
          baseUrl: resolveAppBaseUrl(),
          image,
          config,
        },
        [image.buffer],
      );
    });
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const entry of this.pending.values()) {
      entry.reject(new Error('识别任务已取消'));
    }
    this.pending.clear();
  }
}

/**
 * Build a styled, full-text Excel workbook from recognized waybill items.
 * Strictly exports ONLY tracking numbers & recognition metadata (NO recipient address/phone).
 */
export async function buildWaybillExportWorkbook(
  items: WaybillItem[],
  options: { deduplicate: boolean },
): Promise<{ buffer: ArrayBuffer; rowCount: number }> {
  const seen = new Set<string>();
  const detailRows: Array<Array<string | number>> = [];
  let seq = 0;

  for (const item of items) {
    const num = normalizeTrackingText(item.finalNumber);
    if (options.deduplicate) {
      if (!num || seen.has(num)) continue;
      seen.add(num);
    }

    seq++;
    const statusText = item.manuallyReviewed
      ? num
        ? '已人工确认'
        : '人工跳过留空'
      : item.status
        ? WAYBILL_STATUS_LABELS[item.status]
        : '未处理';

    const sourceText = item.manuallyReviewed
      ? '人工核对'
      : item.status === 'dual_matched'
        ? '条码 + 本地 AI'
        : item.status === 'barcode_verified'
          ? '一维条码'
          : item.usedOcr
            ? '本地 AI 识别'
            : '未识别';

    detailRows.push([
      String(seq),
      num,
      identifyCourierHint(num),
      statusText,
      sourceText,
      item.fileName,
      item.barcodeValues.join(' | '),
      item.ocrCandidates
        .map((c) =>
          c.confidence !== null ? `${c.value} (${(c.confidence * 100).toFixed(0)}%)` : c.value,
        )
        .join(' | '),
      item.detail,
    ]);
  }

  const buffer = await writeStyledWorkbook([
    {
      name: options.deduplicate ? '快递单号（已去重）' : '快递单号识别明细',
      headers: [
        '序号',
        '物流单号',
        '号段参考',
        '确认状态',
        '识别方式',
        '图片文件名',
        '条码解码结果',
        'AI 候选结果',
        '核对说明',
      ],
      rows: detailRows,
      headerFills: [
        'FFE2E8F0',
        'FFDBEAFE',
        'FFDBEAFE',
        'FFFEF3C7',
        'FFFEF3C7',
        'FFF1F5F9',
        'FFF1F5F9',
        'FFF1F5F9',
        'FFF1F5F9',
      ],
    },
  ]);

  return { buffer, rowCount: detailRows.length };
}
