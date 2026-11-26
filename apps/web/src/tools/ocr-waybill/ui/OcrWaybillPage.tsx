import { useState } from 'react';
import { loadVersionedConfig, saveVersionedConfig } from '../../../platform/storage/versionedStorage';
import { useToast } from '../../../platform/ui/ToastContext';

const OCR_CONFIG_KEY = 'ops_toolbox_ocr_endpoint_v1';

interface OcrEndpointConfig {
  schemaVersion: 1;
  url: string;
}

const MOCK_QUEUE = [
  {
    id: 1,
    file: '面单样本_001.jpg',
    status: '条码与 OCR 冲突，待复核',
    barcode: '79000000001001',
    ocr: '79000000001007 (0.892)',
    suggested: '79000000001001',
    detail: '条码解码结尾为 1001，OCR 将末尾模糊数字误识为 7，请核对面单原图。',
  },
  {
    id: 2,
    file: '面单样本_002.jpg',
    status: '仅 OCR 识别，待复核',
    barcode: '（条码折痕未解码）',
    ocr: 'YT0000000009988 (0.941)',
    suggested: 'YT0000000009988',
    detail: '条码区存在反光折痕，OCR 在号码行识别到 15 位圆通单号。',
  },
  {
    id: 3,
    file: '面单样本_003.jpg',
    status: '存在多个号码，待复核',
    barcode: '79000000002055',
    ocr: '79000000002055 (0.961) | 79000000002056 (0.812)',
    suggested: '79000000002055',
    detail: '同图拍到两张相邻面单，请确认主面单号。',
  },
];

export default function OcrWaybillPage() {
  const { pushToast } = useToast();
  const [endpoint, setEndpoint] = useState<string>(() =>
    loadVersionedConfig<OcrEndpointConfig>(
      OCR_CONFIG_KEY,
      (raw) => {
        const obj = raw as { data?: { url?: string } };
        return { schemaVersion: 1, url: obj?.data?.url || 'http://127.0.0.1:8765' };
      },
      () => ({ schemaVersion: 1, url: 'http://127.0.0.1:8765' }),
    ).url,
  );
  const [connStatus, setConnStatus] = useState<'idle' | 'ok' | 'offline'>('idle');
  const [queueIdx, setQueueIdx] = useState(0);
  const [confirmInput, setConfirmInput] = useState(MOCK_QUEUE[0].suggested);

  const testHealth = async () => {
    saveVersionedConfig<OcrEndpointConfig>(OCR_CONFIG_KEY, 1, {
      schemaVersion: 1,
      url: endpoint,
    });
    try {
      const cleanUrl = endpoint.replace(/\/+$/, '');
      const res = await fetch(`${cleanUrl}/health`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) {
        setConnStatus('ok');
        pushToast('已成功连接到本地/内网 OCR 推理服务！', 'ok');
      } else {
        setConnStatus('offline');
        pushToast(`服务返回异常状态 ${res.status}`, 'err');
      }
    } catch {
      setConnStatus('offline');
      pushToast('未检测到运行中的 OCR 服务（当前处于一期离线状态）', 'info');
    }
  };

  const remaining = MOCK_QUEUE.length - queueIdx;
  const current = MOCK_QUEUE[queueIdx];

  const handleConfirmNext = () => {
    const nextIdx = Math.min(MOCK_QUEUE.length, queueIdx + 1);
    setQueueIdx(nextIdx);
    if (MOCK_QUEUE[nextIdx]) {
      setConfirmInput(MOCK_QUEUE[nextIdx].suggested);
    }
    pushToast('已记录复核单号（二期概念演示）', 'ok');
  };

  return (
    <>
      <div className="alert alert-warn">
        <div>
          <strong>二期功能规划与接口预留（一期不含 165MB OCR 模型）：</strong>
          <span>
            双链路单号识别（ZXing-C++ + PaddleOCR）源码已脱敏归档在仓库 <code>services/ocr-worker/</code> 中，模型权重托管于 GitHub Releases。
          </span>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">本地 / 内网 OCR 推理服务配置（预留接口）</h2>
            <div className="card-sub">
              在带显卡主机启动 services/ocr-worker 后，在此填入服务地址即可解锁二期 OCR 能力
            </div>
          </div>
          <span className={`badge badge-${connStatus === 'ok' ? 'ok' : 'neutral'}`}>
            {connStatus === 'ok' ? '服务已连接' : connStatus === 'offline' ? '未检测到服务' : '未连接（二期开放）'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input
            className="input"
            style={{ maxWidth: 360 }}
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
          />
          <button className="btn btn-primary" onClick={testHealth}>
            保存并测试连接
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">二期概念演示：「左图右改」快递单号人工复核台</h2>
            <div className="card-sub">
              自动采用条码与 OCR 一致项，仅将冲突/异常单推进复核队列，回车确认自动下一张
            </div>
          </div>
          <span className={`badge badge-${remaining > 0 ? 'warn' : 'ok'}`}>
            待复核队列：剩余 {remaining} / {MOCK_QUEUE.length} 张
          </span>
        </div>

        {remaining > 0 && current ? (
          <div className="ocr-split">
            <div className="waybill-canvas">
              <svg
                width="100%"
                viewBox="0 0 380 230"
                style={{
                  maxWidth: 380,
                  background: '#fff',
                  border: '1px solid #cbd5e1',
                  borderRadius: 8,
                }}
              >
                <rect
                  x="12"
                  y="12"
                  width="356"
                  height="206"
                  rx="4"
                  fill="#ffffff"
                  stroke="#94a3b8"
                  strokeDasharray="4 3"
                />
                <text x="24" y="38" fontSize="14" fontWeight="bold" fill="#0f172a">
                  示范快递 · 电子面单 ({current.file})
                </text>
                <rect
                  x="24"
                  y="52"
                  width="332"
                  height="58"
                  rx="4"
                  fill="#eff6ff"
                  stroke="#2563eb"
                  strokeWidth="2"
                />
                <g fill="#0f172a">
                  <rect x="40" y="62" width="4" height="36" />
                  <rect x="48" y="62" width="2" height="36" />
                  <rect x="54" y="62" width="6" height="36" />
                  <rect x="65" y="62" width="3" height="36" />
                  <rect x="73" y="62" width="5" height="36" />
                  <rect x="84" y="62" width="2" height="36" />
                  <rect x="92" y="62" width="7" height="36" />
                  <rect x="104" y="62" width="3" height="36" />
                  <rect x="114" y="62" width="4" height="36" />
                  <rect x="124" y="62" width="6" height="36" />
                </g>
                <text x="150" y="86" fontSize="11" fill="#1d4ed8" fontWeight="bold">
                  ZXing 条码高亮框
                </text>
                <rect
                  x="24"
                  y="124"
                  width="332"
                  height="38"
                  rx="4"
                  fill="#fef3c7"
                  stroke="#d97706"
                  strokeWidth="2"
                />
                <text
                  x="34"
                  y="148"
                  fontSize="14"
                  fontFamily="monospace"
                  fontWeight="bold"
                  fill="#92400e"
                >
                  {current.suggested}
                </text>
                <text x="232" y="148" fontSize="11" fill="#b45309" fontWeight="bold">
                  PaddleOCR 数字行
                </text>
                <text x="24" y="192" fontSize="12" fill="#64748b">
                  收寄件人地址与电话不写入导出结果表
                </text>
              </svg>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <span className="badge badge-warn">{current.status}</span>
              </div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{current.detail}</div>
              <div
                style={{
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '10px 12px',
                  fontSize: 12.5,
                }}
              >
                <div>
                  <strong>条码解码：</strong>
                  <span className="mono">{current.barcode}</span>
                </div>
                <div style={{ marginTop: 4 }}>
                  <strong>OCR 候选：</strong>
                  <span className="mono">{current.ocr}</span>
                </div>
              </div>
              <div>
                <label className="field-label">最终确认单号（可直接编辑或回车确认）</label>
                <input
                  className="input mono"
                  value={confirmInput}
                  onChange={(e) => setConfirmInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleConfirmNext();
                  }}
                />
              </div>
              <div className="btn-group btn-group-mobile-full">
                <button className="btn btn-primary" onClick={handleConfirmNext}>
                  确认采用并跳下一张
                </button>
                <button className="btn" onClick={handleConfirmNext}>
                  跳过留空
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: '24px 12px' }}>
            <span className="badge badge-ok" style={{ fontSize: 13, padding: '5px 12px' }}>
              全部 {MOCK_QUEUE.length} 张待复核样本已处理完毕！
            </span>
            <div className="btn-group" style={{ justifyContent: 'center', marginTop: 14 }}>
              <button
                className="btn btn-sm"
                onClick={() => {
                  setQueueIdx(0);
                  setConfirmInput(MOCK_QUEUE[0].suggested);
                }}
              >
                重新演示复核队列
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
