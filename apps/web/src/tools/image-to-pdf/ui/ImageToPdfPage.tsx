import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FileSearch,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { downloadBlob } from '../../../platform/excel/excelIo';
import type { TaskProgressEvent } from '../../../platform/execution/types';
import { Dropzone } from '../../../platform/ui/Dropzone';
import { GlobalImageDropPaste } from '../../../platform/ui/GlobalImageDropPaste';
import {
  filterDuplicateExactFiles,
  isImageFile,
  readImagesFromSystemClipboard,
} from '../../../platform/ui/imageIntake';
import { ProgressBanner } from '../../../platform/ui/ProgressBanner';
import { useToast } from '../../../platform/ui/ToastContext';
import type { ImageOutputMode, ImagePageSizeMode } from '../core/converter';
import type { ImageToPdfWorkerResult, ImageWorkerItemPayload } from '../worker';

interface QueuedImage {
  id: string;
  file: File;
  previewUrl: string;
}

function resolveAppBaseUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  if (typeof window === 'undefined') return base;
  return new URL(base, window.location.href).href;
}

async function decodeWorkingRgba(
  file: File,
  maxLongSide = 1600,
): Promise<{ buffer: ArrayBuffer; width: number; height: number }> {
  let width = 0;
  let height = 0;
  let source: CanvasImageSource;
  let cleanup = () => {};

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    width = bitmap.width;
    height = bitmap.height;
    source = bitmap;
    cleanup = () => bitmap.close();
  } else {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(`无法解码图片：${file.name}`));
        el.src = url;
      });
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      source = img;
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
    if (!ctx) throw new Error('浏览器不支持 Canvas 2D');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(source, 0, 0, outW, outH);
    const data = ctx.getImageData(0, 0, outW, outH).data;
    canvas.width = 0;
    canvas.height = 0;
    return { buffer: data.buffer, width: outW, height: outH };
  } finally {
    cleanup();
  }
}

async function normalizeImageForPdf(
  file: File,
  includeOcrRgba: boolean,
): Promise<ImageWorkerItemPayload> {
  const lower = file.name.toLowerCase();
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  let mime: 'image/png' | 'image/jpeg' = 'image/png';
  let bytes: Uint8Array;

  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || file.type === 'image/jpeg') {
    mime = 'image/jpeg';
    bytes = rawBytes;
  } else if (lower.endsWith('.png') || file.type === 'image/png') {
    mime = 'image/png';
    bytes = rawBytes;
  } else {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(`无法初始化图片画布：${file.name}`);
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 转换失败'))), 'image/png');
    });
    bytes = new Uint8Array(await pngBlob.arrayBuffer());
    canvas.width = 0;
    canvas.height = 0;
  }

  if (!includeOcrRgba) {
    return { name: file.name, mime, bytes };
  }

  const rgba = await decodeWorkingRgba(file, 1600);
  return {
    name: file.name,
    mime,
    bytes,
    ocrBuffer: rgba.buffer,
    ocrWidth: rgba.width,
    ocrHeight: rgba.height,
  };
}

export default function ImageToPdfPage() {
  const { pushToast } = useToast();
  const [queue, setQueue] = useState<QueuedImage[]>([]);
  const [mode, setMode] = useState<ImageOutputMode>('merged');
  const [sizeMode, setSizeMode] = useState<ImagePageSizeMode>('original');
  const [enableOcr, setEnableOcr] = useState<boolean>(false);
  const [mergedName, setMergedName] = useState('图片合并导出.pdf');
  const [progress, setProgress] = useState<TaskProgressEvent | null>(null);
  const [lastSummary, setLastSummary] = useState<{
    filename: string;
    totalTextLines: number;
    enableOcr: boolean;
    pagePreviews: Array<{ name: string; lineCount: number; sampleText: string }>;
  } | null>(null);

  // Persistent worker so the 10.4MB Chinese ONNX model only initializes once per session
  const workerRef = useRef<Worker | null>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    return () => {
      queue.forEach((q) => URL.revokeObjectURL(q.previewUrl));
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  const ensureWorker = (): Worker => {
    if (!workerRef.current) {
      workerRef.current = new Worker(new URL('../worker.ts', import.meta.url), {
        type: 'module',
      });
    }
    return workerRef.current;
  };

  const handleAddImages = (files: File[], source: 'pick' | 'drop' | 'paste' = 'pick') => {
    const valid = files.filter(isImageFile);
    if (valid.length === 0) {
      pushToast('请选择 JPG / PNG / WEBP / BMP 图片文件', 'err');
      return;
    }
    const { fresh, skippedCount } = filterDuplicateExactFiles(
      valid,
      queue.map((q) => q.file),
    );
    if (fresh.length === 0) {
      pushToast(`这 ${skippedCount} 张图片已在队列中，已自动跳过重复文件`, 'info');
      return;
    }
    const added = fresh.map((file, idx) => ({
      id: `${Date.now()}_${idx}_${file.name}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setQueue((prev) => [...prev, ...added]);
    const prefix = source === 'paste' ? '已从剪贴板粘贴' : source === 'drop' ? '已拖入' : '已添加';
    const note = skippedCount > 0 ? `（跳过 ${skippedCount} 张重复文件）` : '';
    pushToast(`${prefix} ${added.length} 张图片${note}`, 'ok');
  };

  const handlePasteButtonClick = async () => {
    try {
      const files = await readImagesFromSystemClipboard();
      if (files.length === 0) {
        pushToast('剪贴板里当前没有图片——请在微信/QQ 里右键「复制图片」后再点此按钮或按 Ctrl+V', 'info');
        return;
      }
      handleAddImages(files, 'paste');
    } catch (err) {
      pushToast(
        err instanceof Error ? err.message : '请直接按键盘 Ctrl+V 粘贴微信/QQ/截图图片',
        'info',
      );
    }
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= queue.length) return;
    const copy = [...queue];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    setQueue(copy);
  };

  const removeItem = (idx: number) => {
    const target = queue[idx];
    if (target) URL.revokeObjectURL(target.previewUrl);
    setQueue((prev) => prev.filter((_, i) => i !== idx));
  };

  const clearAll = () => {
    queue.forEach((q) => URL.revokeObjectURL(q.previewUrl));
    setQueue([]);
    setLastSummary(null);
  };

  const handleGenerate = async () => {
    if (queue.length === 0) {
      pushToast('请先添加至少一张图片', 'err');
      return;
    }
    setLastSummary(null);
    try {
      setProgress({
        phase: 'reading',
        percent: 8,
        message: enableOcr
          ? '正在读取图片并准备本地中文文字识别...'
          : '正在读取并标准化图片格式...',
      });
      const normalized: ImageWorkerItemPayload[] = [];
      for (const item of queue) {
        normalized.push(await normalizeImageForPdf(item.file, enableOcr));
      }

      const transfers: Transferable[] = [];
      for (const n of normalized) {
        transfers.push(n.bytes.buffer);
        if (n.ocrBuffer) transfers.push(n.ocrBuffer);
      }

      const worker = ensureWorker();
      const requestId = `pdf_${++seqRef.current}_${Date.now()}`;

      const out = await new Promise<ImageToPdfWorkerResult>((resolve, reject) => {
        const handleMessage = (
          e: MessageEvent<{
            type: 'progress' | 'result' | 'error';
            requestId: string;
            event?: TaskProgressEvent;
            data?: ImageToPdfWorkerResult;
            error?: string;
          }>,
        ) => {
          const msg = e.data;
          if (!msg || msg.requestId !== requestId) return;
          if (msg.type === 'progress' && msg.event) {
            setProgress(msg.event);
          } else if (msg.type === 'result' && msg.data) {
            worker.removeEventListener('message', handleMessage);
            worker.removeEventListener('error', handleError);
            resolve(msg.data);
          } else if (msg.type === 'error') {
            worker.removeEventListener('message', handleMessage);
            worker.removeEventListener('error', handleError);
            reject(new Error(msg.error || 'PDF 生成失败'));
          }
        };
        const handleError = (err: ErrorEvent) => {
          worker.removeEventListener('message', handleMessage);
          worker.removeEventListener('error', handleError);
          worker.terminate();
          workerRef.current = null;
          reject(new Error(err.message || '后台 PDF 合成线程异常'));
        };

        worker.addEventListener('message', handleMessage);
        worker.addEventListener('error', handleError);
        worker.postMessage(
          {
            requestId,
            payload: {
              items: normalized,
              mode,
              sizeMode,
              mergedFilename: mergedName,
              enableOcr,
              baseUrl: resolveAppBaseUrl(),
            },
          },
          transfers,
        );
      });

      setProgress(null);
      downloadBlob(new Blob([out.buffer], { type: out.mime }), out.filename);
      setLastSummary({
        filename: out.filename,
        totalTextLines: out.totalTextLines,
        enableOcr,
        pagePreviews: out.pagePreviews,
      });
      pushToast(
        enableOcr
          ? `可搜索 PDF 已生成（共写入 ${out.totalTextLines} 行透明中文文字层）`
          : `生成完成：${out.filename}`,
        'ok',
      );
    } catch (err) {
      setProgress(null);
      pushToast(err instanceof Error ? err.message : 'PDF 生成失败', 'err');
    }
  };

  return (
    <>
      <GlobalImageDropPaste
        disabled={Boolean(progress)}
        title="松开鼠标，批量加入待转 PDF 队列"
        subtitle="支持微信 / QQ / 桌面多选拖入图片或整个文件夹，也可随时按 Ctrl+V 粘贴"
        onImages={(files, source) => handleAddImages(files, source)}
        onEmptyDrop={() =>
          pushToast(
            '未读取到图片文件——在微信/QQ 中右键「复制图片」后直接按 Ctrl+V，或从文件夹/桌面拖入即可！',
            'info',
          )
        }
      />

      <div className="alert alert-ok">
        <ShieldCheck size={17} style={{ flexShrink: 0, marginTop: 2 }} />
        <div>
          <strong>100% 浏览器本地合成与中文 OCR · 0 费用 · 图片不上传：</strong>
          默认极速纯图模式秒出 PDF；勾选「写入可搜索中文文字层」后，可在浏览器本地识别印刷中文并写入透明隐形文字层，导出的 PDF 可直接用 Ctrl+F 搜字和鼠标复制。
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">输出排版与文字层设置</h2>
            <div className="card-sub">支持 JPG / PNG / WEBP / BMP，支持桌面拖拽与手机拍照/相册多选</div>
          </div>
          <div className="btn-group btn-group-mobile-full">
            {queue.length > 0 && (
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={Boolean(progress)}
                onClick={clearAll}
              >
                <Trash2 size={13} />
                清空队列
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={handleGenerate}
              disabled={queue.length === 0 || Boolean(progress)}
            >
              <Download size={14} />
              {enableOcr ? '识别中文并生成可搜索 PDF' : '生成并下载 PDF'}
            </button>
          </div>
        </div>

        <div className="form-grid" style={{ marginBottom: 14 }}>
          <div>
            <label className="field-label" htmlFor="pdf-output-mode">导出方式</label>
            <select
              id="pdf-output-mode"
              className="select"
              value={mode}
              disabled={Boolean(progress)}
              onChange={(e) => setMode(e.target.value as ImageOutputMode)}
            >
              <option value="merged">合并为一个多页 PDF</option>
              <option value="separate">每张图片独立生成 PDF（打包 ZIP）</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="pdf-page-size">页面尺寸适配</label>
            <select
              id="pdf-page-size"
              className="select"
              value={sizeMode}
              disabled={Boolean(progress)}
              onChange={(e) => setSizeMode(e.target.value as ImagePageSizeMode)}
            >
              <option value="original">按图片原始尺寸（1:1 无裁剪）</option>
              <option value="a4">A4 纵向居中适配（适合打印）</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="pdf-merged-name">合并文件名</label>
            <input
              id="pdf-merged-name"
              className="input"
              value={mergedName}
              onChange={(e) => setMergedName(e.target.value)}
              disabled={mode === 'separate' || Boolean(progress)}
            />
          </div>
        </div>

        {/* B3 Pure-Browser Searchable Chinese PDF Toggle */}
        <label
          htmlFor="pdf-enable-ocr-toggle"
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 10,
            padding: '12px 14px',
            borderRadius: 10,
            border: enableOcr ? '1.5px solid var(--primary)' : '1px solid var(--border)',
            background: enableOcr ? 'var(--primary-soft)' : 'var(--bg-subtle)',
            cursor: progress ? 'not-allowed' : 'pointer',
            marginBottom: 14,
          }}
        >
          <input
            id="pdf-enable-ocr-toggle"
            type="checkbox"
            checked={enableOcr}
            disabled={Boolean(progress)}
            onChange={(e) => setEnableOcr(e.target.checked)}
            style={{ width: 18, height: 18, marginTop: 2, accentColor: 'var(--primary)' }}
          />
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <FileSearch size={15} color="var(--primary)" />
              <strong>写入可搜索中文文字层（支持 Ctrl+F 搜字与鼠标复制）</strong>
              <span className="badge badge-info">本地中文 AI</span>
            </div>
            <div className="card-sub" style={{ marginTop: 4 }}>
              勾选后保留原图画质，并在原图文字位置铺设透明中文文字层（首次启用自动下载约 10.4 MB 轻量化中文模型并缓存本机，电脑约 2–5 秒/页，不勾选则秒级导出纯图 PDF）。
            </div>
          </div>
        </label>

        <Dropzone
          accept="image/*"
          multiple
          delegateDropToWindow
          title="微信 / QQ / 桌面多选图片或整个文件夹，拖到页面任意位置即可加入"
          subtitle="也可随时按 Ctrl+V 粘贴微信/QQ/截图图片 · 手机端可直接从相册多选并调整页序"
          onFiles={(files) => handleAddImages(files, 'pick')}
        />

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            if (list.length > 0) handleAddImages(list, 'pick');
            e.target.value = '';
          }}
        />
        <div className="btn-group btn-group-mobile-full" style={{ marginTop: 10 }}>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={Boolean(progress)}
            onClick={() => void handlePasteButtonClick()}
          >
            <ClipboardPaste size={15} />
            粘贴剪贴板图片 (Ctrl+V)
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={Boolean(progress)}
            onClick={() => cameraInputRef.current?.click()}
          >
            <Camera size={15} />
            手机拍照追加一页
          </button>
        </div>
      </div>

      <ProgressBanner progress={progress} />

      {lastSummary && lastSummary.enableOcr && (
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                <CheckCircle2 size={17} color="var(--ok-text)" />
                可搜索中文文字层写入摘要
              </h2>
              <div className="card-sub">
                已导出 <strong>{lastSummary.filename}</strong> · 共写入{' '}
                <strong className="mono">{lastSummary.totalTextLines}</strong> 行透明文字层（打开 PDF 后可直接 Ctrl+F 搜索或划选复制）
              </div>
            </div>
          </div>
          {lastSummary.pagePreviews.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {lastSummary.pagePreviews.map((p, i) => (
                <div
                  key={`${p.name}_${i}`}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 8,
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border)',
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                    <strong>
                      第 {i + 1} 页：{p.name}
                    </strong>
                    <span className="badge badge-ok">{p.lineCount} 行文字</span>
                  </div>
                  <div style={{ color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                    {p.sampleText || '（本页未检测到明显文字）'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {queue.length > 0 && (
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">待转换图片队列（共 {queue.length} 张 · 可调整页序）</h2>
          </div>
          <div className="img-grid">
            {queue.map((item, idx) => (
              <div key={item.id} className="img-card">
                <div className="img-thumb">
                  <span className="img-page-num">第 {idx + 1} 页</span>
                  <img src={item.previewUrl} alt={item.file.name} />
                </div>
                <div className="img-meta">
                  <div className="file-name" title={item.file.name}>
                    {item.file.name}
                  </div>
                  <div className="card-sub mono">{Math.round(item.file.size / 1024)} KB</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === 0 || Boolean(progress)}
                      onClick={() => moveItem(idx, -1)}
                      title="前移"
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === queue.length - 1 || Boolean(progress)}
                      onClick={() => moveItem(idx, 1)}
                      title="后移"
                    >
                      <ArrowDown size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      style={{ marginLeft: 'auto' }}
                      disabled={Boolean(progress)}
                      onClick={() => removeItem(idx)}
                    >
                      移除
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
