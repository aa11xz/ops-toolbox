import { useState } from 'react';
import { ChevronDown, ChevronRight, Cpu, DownloadCloud, Trash2 } from 'lucide-react';
import { useToast } from '../../../platform/ui/ToastContext';
import type { ModelLoadProgress } from '../engine/onnxOcrEngine';

interface AdvancedEngineDrawerProps {
  modelStatus: ModelLoadProgress | null;
  remoteEndpoint: string;
  onRemoteEndpointChange: (url: string) => void;
  onPreloadModel: () => void;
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

  const handleClearModelCache = async () => {
    try {
      if (typeof caches !== 'undefined') {
        await caches.delete('ops-toolbox-ocr-models-v1');
      }
      pushToast('已清除本机浏览器缓存的本地 AI 模型文件', 'ok');
    } catch {
      pushToast('清除缓存失败，可直接在浏览器设置中清理站点数据', 'err');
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
          <strong>高级设置：本地 AI 模型缓存与未来扩展接口</strong>
        </div>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text-muted)', fontSize: 12.5 }}>
          {modelStatus?.status === 'ready' ? '本地 AI 已就绪' : '按需自动加载'}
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
            <div style={{ fontWeight: 700, marginBottom: 4 }}>
              当前主力引擎：100% 纯浏览器本地双层识别（免费 · 零上传）
            </div>
            <div style={{ color: 'var(--text-secondary)', marginBottom: 10 }}>
              第 1 关使用 0.9 MB 一维条码引擎（自动屏蔽二维码与商品条码）；仅当条码模糊扫不出或开启“严格双核模式”时，自动在本地下载约 12 MB 轻量化单号 AI 模型并永久缓存在当前浏览器中，以后离线也能用。
            </div>
            <div className="btn-group">
              <button
                type="button"
                className="btn btn-sm"
                disabled={isBusy}
                onClick={onPreloadModel}
              >
                <DownloadCloud size={14} />
                提前下载并缓存本地 AI 模型（约 12 MB）
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                disabled={isBusy}
                onClick={handleClearModelCache}
              >
                <Trash2 size={14} />
                清除本地模型缓存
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
              <strong>未来扩展接口：外部云端大模型 / 自有电脑 GPU 服务（预留）</strong>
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
