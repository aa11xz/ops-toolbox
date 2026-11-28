import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Cpu,
  DownloadCloud,
  FolderArchive,
  HardDriveDownload,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { downloadBlob } from '../../../platform/excel/excelIo';
import {
  clearAllCachedOcrAssets,
  exportCachedModelsAsZip,
  importOfflineModelFiles,
  inspectCachedAssets,
  type CachedAssetStatus,
} from '../../../platform/ocr/modelCacheStore';
import { useToast } from '../../../platform/ui/ToastContext';
import type { ModelLoadProgress } from '../engine/onnxOcrEngine';
import { resolveAppBaseUrl } from '../engine/waybillSessionClient';

interface AdvancedEngineDrawerProps {
  modelStatus: ModelLoadProgress | null;
  remoteEndpoint: string;
  onRemoteEndpointChange: (url: string) => void;
  onPreloadModel: () => Promise<void>;
  isBusy: boolean;
}

export function AdvancedEngineDrawer({
  modelStatus,
  remoteEndpoint,
  onRemoteEndpointChange,
  onPreloadModel,
  isBusy,
}: AdvancedEngineDrawerProps) {
  const { pushToast } = useToast();
  const [open, setOpen] = useState(false);
  const [connStatus, setConnStatus] = useState<'idle' | 'ok' | 'offline'>('idle');
  const [cacheList, setCacheList] = useState<CachedAssetStatus[]>([]);
  const [cacheBusy, setCacheBusy] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  const refreshCacheInfo = async () => {
    const list = await inspectCachedAssets(resolveAppBaseUrl());
    setCacheList(list);
  };

  useEffect(() => {
    if (open) {
      void refreshCacheInfo();
    }
  }, [open, modelStatus?.status]);

  const cachedTotalBytes = cacheList.reduce((acc, item) => acc + (item.cached ? item.bytes : 0), 0);
  const cachedCount = cacheList.filter((c) => c.cached).length;

  const handlePreload = async () => {
    await onPreloadModel();
    await refreshCacheInfo();
  };

  const handleClearModelCache = async () => {
    try {
      await clearAllCachedOcrAssets();
      await refreshCacheInfo();
      pushToast('已清除本机浏览器缓存的本地 AI 模型与 WASM 文件', 'ok');
    } catch {
      pushToast('清除缓存失败，可直接在浏览器设置中清理站点数据', 'err');
    }
  };

  const handleExportOfflineZip = async () => {
    setCacheBusy(true);
    try {
      const { blob, count, totalBytes } = await exportCachedModelsAsZip(resolveAppBaseUrl());
      downloadBlob(blob, '轻舟办公台_离线AI模型包.zip');
      pushToast(
        `已打包导出 ${count} 个缓存文件（${(totalBytes / 1024 / 1024).toFixed(1)} MB），可直接发给同事拖入网页秒导入！`,
        'ok',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '打包离线模型失败', 'err');
    } finally {
      setCacheBusy(false);
    }
  };

  const handleImportOfflineFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setCacheBusy(true);
    try {
      const { imported, skipped } = await importOfflineModelFiles(files, resolveAppBaseUrl());
      await refreshCacheInfo();
      if (imported.length > 0) {
        pushToast(
          `成功写入 ${imported.length} 个文件到本机浏览器持久缓存（${imported.join('、')}），免公网下载立即可用！`,
          'ok',
        );
      } else {
        pushToast(
          `未识别到有效的模型文件（已忽略：${skipped.slice(0, 3).join('、')}）`,
          'err',
        );
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导入离线模型失败', 'err');
    } finally {
      setCacheBusy(false);
    }
  };

  const handleTestRemote = async () => {
    const clean = remoteEndpoint.trim().replace(/\/+$/, '');
    if (!clean) {
      pushToast('请先填写服务地址（例如 http://127.0.0.1:8765）', 'info');
      return;
    }
    try {
      const res = await fetch(`${clean}/health`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) {
        setConnStatus('ok');
        pushToast('已连通扩展 OCR 服务！', 'ok');
      } else {
        setConnStatus('offline');
        pushToast(`服务返回异常状态 ${res.status}`, 'err');
      }
    } catch {
      setConnStatus('offline');
      pushToast('未检测到运行中的外部 OCR 服务（不影响纯浏览器本地识别）', 'info');
    }
  };

  return (
    <div className="card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'transparent',
          border: 'none',
          padding: 0,
          textAlign: 'left',
          color: 'var(--text-primary)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Cpu size={16} color="var(--primary)" />
          <strong>本地 AI 模型缓存管理 · 离线模型包导入/导出 · 扩展接口</strong>
        </div>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text-muted)', fontSize: 12.5 }}>
          {modelStatus?.status === 'ready'
            ? '本地 AI 已就绪'
            : cachedCount > 0
              ? `本机已缓存 ${cachedCount} 项`
              : '展开管理 / 离线导入'}
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </span>
      </button>

      {open && (
        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: 'var(--bg-subtle)',
              border: '1px solid var(--border)',
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
              <strong>本机浏览器持久缓存状态（共 {(cachedTotalBytes / 1024 / 1024).toFixed(1)} MB）</strong>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void refreshCacheInfo()}
              >
                <RefreshCw size={13} />
                刷新状态
              </button>
            </div>

            <div style={{ color: 'var(--text-secondary)', marginBottom: 10 }}>
              模型与 WASM 运行库均保存在当前浏览器的持久存储（<code>Cache Storage</code>）内，<strong>关闭网页、关浏览器或重启电脑都不会清除，不会重复下载</strong>（仅无痕模式、换浏览器或手动清理站点缓存时会清空）。如果大陆不挂加速首次下载较慢，可在一台电脑下好后点击「导出离线模型包」发给同事，拖入导入 1 秒完成。
            </div>

            {cacheList.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                {cacheList.map((entry) => (
                  <span
                    key={entry.asset.relPath}
                    className={`badge badge-${entry.cached ? 'ok' : 'neutral'}`}
                  >
                    {entry.cached ? '已缓存' : '未缓存'} · {entry.asset.label}
                    {entry.cached ? ` (${(entry.bytes / 1024 / 1024).toFixed(1)}MB)` : ''}
                  </span>
                ))}
              </div>
            )}

            <input
              ref={importInputRef}
              type="file"
              accept=".zip,.onnx,.wasm,.txt,.mjs"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                if (list.length > 0) void handleImportOfflineFiles(list);
                e.target.value = '';
              }}
            />

            <div className="btn-group">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={isBusy || cacheBusy}
                onClick={() => void handlePreload()}
              >
                <DownloadCloud size={14} />
                提前并行下载并永久缓存本地 AI
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={isBusy || cacheBusy || cachedCount === 0}
                onClick={() => void handleExportOfflineZip()}
              >
                <FolderArchive size={14} />
                导出离线模型包 (ZIP 发给同事)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={isBusy || cacheBusy}
                onClick={() => importInputRef.current?.click()}
              >
                <Upload size={14} />
                导入离线模型包 (.zip / .onnx)
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={isBusy || cacheBusy}
                onClick={() => void handleClearModelCache()}
              >
                <Trash2 size={14} />
                清除本机缓存
              </button>
            </div>
          </div>

          <div
            style={{
              padding: 12,
              borderRadius: 10,
              background: 'var(--bg-subtle)',
              border: '1px solid var(--border)',
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
              <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <HardDriveDownload size={14} />
                未来扩展接口：外部云端大模型 / 自有电脑 GPU 服务（预留）
              </strong>
              <span className={`badge badge-${connStatus === 'ok' ? 'ok' : 'neutral'}`}>
                {connStatus === 'ok' ? '外部服务已连通' : '当前使用纯浏览器本地'}
              </span>
            </div>
            <div style={{ color: 'var(--text-secondary)', marginBottom: 10 }}>
              日常使用无需填写。如果后续需要接入自建 Python OCR 服务（<code>services/ocr-worker/</code>）或大厂云端视觉 API 代理，可在此保存并测试连通性。
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="input"
                style={{ maxWidth: 360 }}
                placeholder="例如 https://你的服务地址 或 http://127.0.0.1:8765"
                value={remoteEndpoint}
                onChange={(e) => onRemoteEndpointChange(e.target.value)}
              />
              <button type="button" className="btn btn-sm" onClick={handleTestRemote}>
                测试连接
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
