import { useMemo, useState } from 'react';
import {
  ArrowRightCircle,
  Copy,
  Download,
  Eye,
  Search,
  Trash2,
} from 'lucide-react';
import { WAYBILL_STATUS_LABELS } from '../core/combiner';
import { identifyCourierHint, normalizeTrackingText } from '../core/numberRules';
import {
  isItemConfirmed,
  needsManualReview,
  type WaybillItem,
} from '../engine/waybillSessionClient';
import type { ReviewScope } from './ReviewWorkbench';

export type ResultFilter = 'all' | 'confirmed' | 'review' | 'duplicate' | 'not_found';

interface ResultListProps {
  items: WaybillItem[];
  duplicateMap: Map<string, string[]>;
  isExporting: boolean;
  onInspect: (id: string, preferredScope: ReviewScope) => void;
  onRemoveItem: (id: string) => void;
  onExportExcel: (deduplicate: boolean) => void;
  onCopyNumbers: () => void;
  onSendToLogistics: () => void;
}

export function ResultList({
  items,
  duplicateMap,
  isExporting,
  onInspect,
  onRemoveItem,
  onExportExcel,
  onCopyNumbers,
  onSendToLogistics,
}: ResultListProps) {
  const [filter, setFilter] = useState<ResultFilter>('all');
  const [keyword, setKeyword] = useState('');

  const counts = useMemo(() => {
    let confirmed = 0;
    let review = 0;
    let duplicate = 0;
    let notFound = 0;

    for (const item of items) {
      if (isItemConfirmed(item)) confirmed++;
      if (needsManualReview(item)) review++;
      const norm = normalizeTrackingText(item.finalNumber);
      if (norm && (duplicateMap.get(norm)?.length ?? 0) > 1) duplicate++;
      if (item.state === 'done' && !norm) notFound++;
    }
    return { all: items.length, confirmed, review, duplicate, notFound };
  }, [items, duplicateMap]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return items.filter((item) => {
      const norm = normalizeTrackingText(item.finalNumber);
      const isDup = Boolean(norm && (duplicateMap.get(norm)?.length ?? 0) > 1);
      if (filter === 'confirmed' && !isItemConfirmed(item)) return false;
      if (filter === 'review' && !needsManualReview(item)) return false;
      if (filter === 'duplicate' && !isDup) return false;
      if (filter === 'not_found' && !(item.state === 'done' && !norm)) return false;

      if (q) {
        const hay = `${item.fileName} ${item.finalNumber} ${item.suggestedNumber ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, filter, keyword, duplicateMap]);

  const hasConfirmed = counts.confirmed > 0;

  const scopeForItem = (item: WaybillItem): ReviewScope => {
    if (filter === 'confirmed') return 'passed';
    if (filter === 'review') return 'review';
    return isItemConfirmed(item) ? 'passed' : 'all';
  };

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">识别结果明细与导出（内嵌单号小图方便抽查绿灯）</h2>
          <div className="card-sub">
            点任意行小图或「抽查/核对」可看完整原图并连续翻页；导出表格全列纯文本，绝不含地址电话
          </div>
        </div>
        <div className="btn-group btn-group-mobile-full">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!hasConfirmed}
            onClick={onSendToLogistics}
          >
            <ArrowRightCircle size={16} />
            一键带入物流对账
          </button>
          <button
            type="button"
            className="btn btn-success"
            disabled={items.length === 0 || isExporting}
            onClick={() => onExportExcel(true)}
          >
            <Download size={16} />
            {isExporting ? '正在生成...' : '导出 Excel（去重）'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={items.length === 0 || isExporting}
            onClick={() => onExportExcel(false)}
          >
            <Download size={15} />
            {isExporting ? '正在生成...' : '导出全量明细'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={!hasConfirmed}
            onClick={onCopyNumbers}
          >
            <Copy size={15} />
            复制单号
          </button>
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          marginBottom: 12,
        }}
      >
        <div className="filter-pills">
          <button
            type="button"
            className={`pill${filter === 'all' ? ' active' : ''}`}
            onClick={() => setFilter('all')}
          >
            全部 ({counts.all})
          </button>
          <button
            type="button"
            className={`pill${filter === 'confirmed' ? ' active' : ''}`}
            onClick={() => setFilter('confirmed')}
          >
            绿灯已确认 ({counts.confirmed})
          </button>
          <button
            type="button"
            className={`pill${filter === 'review' ? ' active' : ''}`}
            onClick={() => setFilter('review')}
          >
            待核对 ({counts.review})
          </button>
          <button
            type="button"
            className={`pill${filter === 'duplicate' ? ' active' : ''}`}
            onClick={() => setFilter('duplicate')}
          >
            重复拍摄 ({counts.duplicate})
          </button>
          <button
            type="button"
            className={`pill${filter === 'not_found' ? ' active' : ''}`}
            onClick={() => setFilter('not_found')}
          >
            未识别 ({counts.notFound})
          </button>
        </div>

        <div style={{ position: 'relative', minWidth: 210, flex: '0 1 260px' }}>
          <Search
            size={14}
            style={{
              position: 'absolute',
              left: 10,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-muted)',
            }}
          />
          <input
            className="input input-sm"
            style={{ paddingLeft: 30 }}
            placeholder="搜索文件名或单号..."
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
      </div>

      {/* Desktop Table */}
      <div className="table-wrap desktop-only-table">
        <table>
          <thead>
            <tr>
              <th style={{ width: 46 }}>#</th>
              <th>图片文件名</th>
              <th style={{ width: 210 }}>单号区小图（点图看原图）</th>
              <th>最终单号</th>
              <th>状态</th>
              <th>识别方式</th>
              <th style={{ width: 138 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 24 }}>
                  当前筛选条件下没有记录
                </td>
              </tr>
            ) : (
              filtered.map((item, idx) => {
                const norm = normalizeTrackingText(item.finalNumber);
                const dupCount = norm ? (duplicateMap.get(norm)?.length ?? 0) : 0;
                const needRev = needsManualReview(item);
                const rowClass =
                  item.state !== 'done'
                    ? ''
                    : needRev
                      ? item.status === 'not_found' || item.status === 'error'
                        ? 'row-err'
                        : 'row-warn'
                      : norm
                        ? 'row-ok'
                        : '';

                const statusText =
                  item.state === 'queued'
                    ? '等待识别'
                    : item.state === 'processing'
                      ? '正在识别...'
                      : item.manuallyReviewed
                        ? norm
                          ? '已人工确认'
                          : '人工跳过'
                        : item.status
                          ? WAYBILL_STATUS_LABELS[item.status]
                          : '未知';

                const badgeTone =
                  item.state !== 'done'
                    ? 'neutral'
                    : needRev
                      ? item.status === 'not_found' || item.status === 'error'
                        ? 'err'
                        : 'warn'
                      : norm
                        ? 'ok'
                        : 'neutral';

                const methodText =
                  item.state !== 'done'
                    ? '—'
                    : item.manuallyReviewed
                      ? '人工核对'
                      : item.status === 'dual_matched'
                        ? '条码 + AI'
                        : item.status === 'barcode_verified'
                          ? '一维条码'
                          : item.usedOcr
                            ? '本地 AI'
                            : '条码未扫出';

                return (
                  <tr key={item.id} className={rowClass}>
                    <td className="mono">{idx + 1}</td>
                    <td
                      style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      title={item.fileName}
                    >
                      {item.fileName}
                    </td>
                    <td>
                      {item.stripDataUrl ? (
                        <button
                          type="button"
                          className="waybill-row-strip-btn"
                          onClick={() => onInspect(item.id, scopeForItem(item))}
                          title="点击进入左图右改核对台查看完整原图"
                        >
                          <img
                            src={item.stripDataUrl}
                            alt={item.fileName}
                            className="waybill-row-strip-img"
                          />
                        </button>
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>—</span>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span className="mono" style={{ fontWeight: 700 }}>
                          {norm || (item.suggestedNumber ? `建议：${item.suggestedNumber}` : '—')}
                        </span>
                        {norm && (
                          <span className="badge badge-info">{identifyCourierHint(norm)}</span>
                        )}
                        {dupCount > 1 && (
                          <span className="badge badge-warn">重复 ×{dupCount}</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span className={`badge badge-${badgeTone}`}>{statusText}</span>
                    </td>
                    <td style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                      {methodText}
                      {item.durationMs > 0 ? ` · ${item.durationMs}ms` : ''}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={item.state !== 'done'}
                          onClick={() => onInspect(item.id, scopeForItem(item))}
                        >
                          <Eye size={13} />
                          {needRev ? '核对' : '抽查'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => onRemoveItem(item.id)}
                          title="移除此图片"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile Cards */}
      <div className="mobile-cards">
        {filtered.length === 0 ? (
          <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>
            当前筛选条件下没有记录
          </div>
        ) : (
          filtered.map((item) => {
            const norm = normalizeTrackingText(item.finalNumber);
            const dupCount = norm ? (duplicateMap.get(norm)?.length ?? 0) : 0;
            const needRev = needsManualReview(item);
            const cardTone =
              item.state !== 'done'
                ? ''
                : needRev
                  ? item.status === 'not_found' || item.status === 'error'
                    ? 'kind-err'
                    : 'kind-warn'
                  : norm
                    ? 'kind-ok'
                    : '';

            const statusText =
              item.state === 'queued'
                ? '等待识别'
                : item.state === 'processing'
                  ? '正在识别...'
                  : item.manuallyReviewed
                    ? norm
                      ? '已人工确认'
                      : '人工跳过'
                    : item.status
                      ? WAYBILL_STATUS_LABELS[item.status]
                      : '未知';

            return (
              <div key={item.id} className={`mobile-card-item ${cardTone}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                  <strong className="file-name">{item.fileName}</strong>
                  <span
                    className={`badge badge-${
                      needRev
                        ? item.status === 'not_found' || item.status === 'error'
                          ? 'err'
                          : 'warn'
                        : norm
                          ? 'ok'
                          : 'neutral'
                    }`}
                  >
                    {statusText}
                  </span>
                </div>

                {item.stripDataUrl && (
                  <button
                    type="button"
                    className="waybill-row-strip-btn"
                    style={{ width: '100%' }}
                    onClick={() => onInspect(item.id, scopeForItem(item))}
                  >
                    <img
                      src={item.stripDataUrl}
                      alt={item.fileName}
                      className="waybill-row-strip-img"
                      style={{ maxWidth: '100%' }}
                    />
                  </button>
                )}

                <div className="mobile-kv">
                  <span className="mobile-kv-label">单号</span>
                  <span className="mono" style={{ fontWeight: 700 }}>
                    {norm || (item.suggestedNumber ? `建议：${item.suggestedNumber}` : '未识别')}
                  </span>
                </div>

                {dupCount > 1 && (
                  <div className="mobile-kv">
                    <span className="mobile-kv-label">提示</span>
                    <span className="badge badge-warn">重复拍摄 ×{dupCount}</span>
                  </div>
                )}

                <div className="btn-group" style={{ marginTop: 2 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    style={{ flex: 1 }}
                    disabled={item.state !== 'done'}
                    onClick={() => onInspect(item.id, scopeForItem(item))}
                  >
                    <Eye size={14} />
                    {needRev ? '看原图核对' : '看原图抽查/修改'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => onRemoveItem(item.id)}
                  >
                    <Trash2 size={14} />
                    删除
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
