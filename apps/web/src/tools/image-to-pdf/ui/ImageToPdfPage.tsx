import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Download, Trash2 } from 'lucide-react';
import { downloadBlob } from '../../../platform/excel/excelIo';
import { runInWorker } from '../../../platform/execution/workerRunner';
import type { TaskProgressEvent } from '../../../platform/execution/types';
import { Dropzone } from '../../../platform/ui/Dropzone';
import { ProgressBanner } from '../../../platform/ui/ProgressBanner';
import { useToast } from '../../../platform/ui/ToastContext';
import type { ImageItemInput, ImageOutputMode, ImagePageSizeMode } from '../core/converter';

function createImageWorker() {
  return new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
}

interface QueuedImage {
  id: string;
  file: File;
  previewUrl: string;
}

async function normalizeImageForPdf(file: File): Promise<ImageItemInput> {
  const lower = file.name.toLowerCase();
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || file.type === 'image/jpeg') {
    return { name: file.name, mime: 'image/jpeg', bytes: rawBytes };
  }
  if (lower.endsWith('.png') || file.type === 'image/png') {
    return { name: file.name, mime: 'image/png', bytes: rawBytes };
  }

  // Fallback: convert WEBP / BMP / GIF first frame via browser Canvas to PNG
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
  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
  return { name: file.name, mime: 'image/png', bytes: pngBytes };
}

export default function ImageToPdfPage() {
  const { pushToast } = useToast();
  const [queue, setQueue] = useState<QueuedImage[]>([]);
  const [mode, setMode] = useState<ImageOutputMode>('merged');
  const [sizeMode, setSizeMode] = useState<ImagePageSizeMode>('original');
  const [mergedName, setMergedName] = useState('图片合并导出.pdf');
  const [progress, setProgress] = useState<TaskProgressEvent | null>(null);

  useEffect(() => {
    return () => {
      queue.forEach((q) => URL.revokeObjectURL(q.previewUrl));
    };
  }, []);

  const handleAddImages = (files: File[]) => {
    const valid = files.filter((f) =>
      /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name) || f.type.startsWith('image/'),
    );
    if (valid.length === 0) {
      pushToast('请选择 JPG / PNG / WEBP / BMP 图片文件', 'err');
      return;
    }
    const added = valid.map((file, idx) => ({
      id: `${Date.now()}_${idx}_${file.name}`,
      file,
      previewUrl: URL.createObjectURL(file),
    }));
    setQueue((prev) => [...prev, ...added]);
    pushToast(`已添加 ${added.length} 张图片`, 'ok');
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
  };

  const handleGenerate = async () => {
    if (queue.length === 0) {
      pushToast('请先添加至少一张图片', 'err');
      return;
    }
    try {
      setProgress({ phase: 'reading', percent: 15, message: '正在读取并标准化图片格式...' });
      const normalized = await Promise.all(queue.map((q) => normalizeImageForPdf(q.file)));
      const transfers = normalized.map((n) => n.bytes.buffer);
      const out = await runInWorker<unknown, { buffer: ArrayBuffer; filename: string; mime: string }>(
        createImageWorker,
        {
          items: normalized,
          mode,
          sizeMode,
          mergedFilename: mergedName,
        },
        setProgress,
        transfers,
      );
      setProgress(null);
      downloadBlob(new Blob([out.buffer], { type: out.mime }), out.filename);
      pushToast(`生成完成：${out.filename}`, 'ok');
    } catch (err) {
      setProgress(null);
      pushToast(err instanceof Error ? err.message : 'PDF 生成失败', 'err');
    }
  };

  return (
    <>
      <div className="alert alert-info">
        <div>
          <strong>纯前端极速图片 PDF 模式（无 OCR 文字层）：</strong>
          <span>
            适合快速将发货回执、快递面单、单据拍照合并为 PDF 归档。需要生成可复制文字的 OCR PDF，可在二期连接本地 OCR 服务一键开启。
          </span>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">输出排版设置</h2>
            <div className="card-sub">支持 JPG / PNG / WEBP / BMP 本地无压缩合成</div>
          </div>
          <div className="btn-group btn-group-mobile-full">
            {queue.length > 0 && (
              <button className="btn btn-sm btn-danger" onClick={clearAll}>
                <Trash2 size={13} />
                清空队列
              </button>
            )}
            <button className="btn btn-sm btn-primary" onClick={handleGenerate} disabled={queue.length === 0}>
              <Download size={14} />
              生成并下载 PDF
            </button>
          </div>
        </div>

        <div className="form-grid" style={{ marginBottom: 14 }}>
          <div>
            <label className="field-label">导出方式</label>
            <select
              className="select"
              value={mode}
              onChange={(e) => setMode(e.target.value as ImageOutputMode)}
            >
              <option value="merged">合并为一个多页 PDF</option>
              <option value="separate">每张图片独立生成 PDF（打包 ZIP）</option>
            </select>
          </div>
          <div>
            <label className="field-label">页面尺寸适配</label>
            <select
              className="select"
              value={sizeMode}
              onChange={(e) => setSizeMode(e.target.value as ImagePageSizeMode)}
            >
              <option value="original">按图片原始尺寸（1:1 无裁剪）</option>
              <option value="a4">A4 纵向居中适配（适合打印）</option>
            </select>
          </div>
          <div>
            <label className="field-label">合并文件名</label>
            <input
              className="input"
              value={mergedName}
              onChange={(e) => setMergedName(e.target.value)}
              disabled={mode === 'separate'}
            />
          </div>
        </div>

        <Dropzone
          accept="image/*"
          multiple
          title="点击从相册/文件选择或拖拽多张图片"
          subtitle="手机端可直接从系统相册多选面单照片并调整页序"
          onFiles={handleAddImages}
        />
      </div>

      <ProgressBanner progress={progress} />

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
                      className="btn btn-sm"
                      disabled={idx === 0}
                      onClick={() => moveItem(idx, -1)}
                      title="前移"
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={idx === queue.length - 1}
                      onClick={() => moveItem(idx, 1)}
                      title="后移"
                    >
                      <ArrowDown size={13} />
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      style={{ marginLeft: 'auto' }}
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
