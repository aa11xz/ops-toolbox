import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { cleanStr, downloadBlob } from '../../../platform/excel/excelIo';
import type { ShopTwoInOneResult } from '../core/twoInOneEngine';

interface Mode1ResultsViewProps {
  shopResults: ShopTwoInOneResult[];
  downloadBuffer: ArrayBuffer;
  downloadFilename: string;
  isZip: boolean;
  onBackToConfig: () => void;
}

export function Mode1ResultsView({
  shopResults,
  downloadBuffer,
  downloadFilename,
  isZip,
  onBackToConfig,
}: Mode1ResultsViewProps) {
  const [selectedShopIdx, setSelectedShopIdx] = useState(0);
  const [statusFilter, setStatusFilter] = useState<'全部' | '异常' | '关注' | '正常'>('全部');
  const [searchQuery, setSearchQuery] = useState('');

  const activeShop = shopResults[selectedShopIdx] ?? shopResults[0];

  const previewData = useMemo(() => {
    if (!activeShop) return { headers: [], rows: [] };
    const headers = activeShop.returnHeaders;
    const concIdx = headers.indexOf('比对结论');
    const q = searchQuery.trim().toLowerCase();

    const rows = activeShop.returnRows.filter((row) => {
      const conc = concIdx >= 0 ? cleanStr(row[concIdx]) : '';
      if (statusFilter === '异常' && !conc.startsWith('异常：') && !conc.startsWith('反向差异：')) {
        return false;
      }
      if (statusFilter === '关注' && !conc.startsWith('关注：')) return false;
      if (statusFilter === '正常' && !conc.startsWith('正常：')) return false;
      if (q) {
        return row.some((cell) => cleanStr(cell).toLowerCase().includes(q));
      }
      return true;
    });

    // Also include reverse-diff anomalies when showing 全部 or 异常
    const revRows =
      statusFilter === '全部' || statusFilter === '异常'
        ? activeShop.anomalyRows.filter((row) => {
            const conc = concIdx >= 0 ? cleanStr(row[concIdx]) : '';
            if (!conc.startsWith('反向差异：')) return false;
            if (q) return row.some((cell) => cleanStr(cell).toLowerCase().includes(q));
            return true;
          })
        : [];

    return { headers, rows: [...revRows, ...rows] };
  }, [activeShop, statusFilter, searchQuery]);

  if (!activeShop) return null;

  const concColIdx = previewData.headers.indexOf('比对结论');
  const keyColIdx = 0;
  const shopColIdx = previewData.headers.indexOf('店铺');
  const matchColIdx = previewData.headers.indexOf('2合1匹配状态');

  const handleDownload = () => {
    const mime = isZip
      ? 'application/zip'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    downloadBlob(new Blob([downloadBuffer], { type: mime }), downloadFilename);
  };

  return (
    <>
      {shopResults.length > 1 && (
        <div className="filter-pills" style={{ marginBottom: 12 }}>
          {shopResults.map((sr, i) => (
            <button
              key={sr.shop}
              className={`pill${i === selectedShopIdx ? ' active' : ''}`}
              onClick={() => setSelectedShopIdx(i)}
            >
              店铺：{sr.shop}
            </button>
          ))}
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">2合1 主表唯一主键数</div>
          <div className="kpi-value mono">{activeShop.stats.masterTotalKeys}</div>
          <div className="kpi-note">
            命中 {activeShop.stats.bothMatched} · 仅A {activeShop.stats.onlyLeft} · 仅B{' '}
            {activeShop.stats.onlyRight}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">退回表记录数</div>
          <div className="kpi-value mono">{activeShop.stats.retRows}</div>
          <div className="kpi-note">唯一主键 {activeShop.stats.retUniqueKeys} 个</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">需人工跟进异常/关注</div>
          <div className="kpi-value mono" style={{ color: 'var(--err-text)' }}>
            {activeShop.stats.anomalyTotal}
          </div>
          <div className="kpi-note">含反向差异 {activeShop.stats.reverseOnlyIn2in1Ret} 条</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">退回单退款成功商品金额</div>
          <div className="kpi-value mono" style={{ color: 'var(--ok-text)' }}>
            ¥ {activeShop.stats.retRefundedGoodsAmount.toFixed(2)}
          </div>
          <div className="kpi-note">按唯一主键去重统计</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">步骤 3：网页即时核对与 5-Sheet Excel 导出</h2>
            <div className="card-sub">
              默认展示前 200 条筛查记录；完整明细与主表请点击右侧导出 Excel
            </div>
          </div>
          <div className="btn-group btn-group-mobile-full">
            <button className="btn btn-sm" onClick={onBackToConfig}>
              返回调整配置
            </button>
            <button className="btn btn-sm btn-success" onClick={handleDownload}>
              <Download size={14} />
              导出 {isZip ? '全部店铺 ZIP' : '5-Sheet Excel'}
            </button>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            marginBottom: 12,
          }}
        >
          <div className="filter-pills">
            {(['全部', '异常', '关注', '正常'] as const).map((f) => (
              <button
                key={f}
                className={`pill${statusFilter === f ? ' active' : ''}`}
                onClick={() => setStatusFilter(f)}
              >
                {f}
              </button>
            ))}
          </div>
          <input
            className="input"
            style={{ maxWidth: 280 }}
            placeholder="搜索订单号 / 运单号 / 结论..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {/* Desktop Table */}
        <div className="table-wrap desktop-only-table">
          <table>
            <thead>
              <tr>
                {previewData.headers.slice(0, 8).map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {previewData.rows.slice(0, 200).map((row, rIdx) => {
                const conc = concColIdx >= 0 ? cleanStr(row[concColIdx]) : '';
                const rowCls =
                  conc.startsWith('异常：') || conc.startsWith('反向差异：')
                    ? 'row-err'
                    : conc.startsWith('关注：')
                      ? 'row-warn'
                      : conc.startsWith('正常：')
                        ? 'row-ok'
                        : '';
                return (
                  <tr key={rIdx} className={rowCls}>
                    {previewData.headers.slice(0, 8).map((_, cIdx) => (
                      <td key={cIdx} className={cIdx === 0 ? 'mono' : ''}>
                        {cIdx === concColIdx ? (
                          <span
                            className={`badge badge-${
                              rowCls === 'row-err' ? 'err' : rowCls === 'row-warn' ? 'warn' : 'ok'
                            }`}
                          >
                            {cleanStr(row[cIdx])}
                          </span>
                        ) : (
                          cleanStr(row[cIdx])
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
              {previewData.rows.length === 0 && (
                <tr>
                  <td colSpan={Math.max(1, Math.min(8, previewData.headers.length))} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>
                    无匹配记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="mobile-cards">
          {previewData.rows.slice(0, 100).map((row, rIdx) => {
            const conc = concColIdx >= 0 ? cleanStr(row[concColIdx]) : '';
            const kind =
              conc.startsWith('异常：') || conc.startsWith('反向差异：')
                ? 'err'
                : conc.startsWith('关注：')
                  ? 'warn'
                  : 'ok';
            return (
              <div key={rIdx} className={`mobile-card-item kind-${kind}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <strong className="mono">{cleanStr(row[keyColIdx])}</strong>
                  {shopColIdx >= 0 && <span className="badge badge-neutral">{cleanStr(row[shopColIdx])}</span>}
                </div>
                {conc && <span className={`badge badge-${kind}`}>{conc}</span>}
                {matchColIdx >= 0 && (
                  <div className="mobile-kv">
                    <span className="mobile-kv-label">2合1匹配状态</span>
                    <span>{cleanStr(row[matchColIdx]) || '—'}</span>
                  </div>
                )}
              </div>
            );
          })}
          {previewData.rows.length === 0 && (
            <div className="alert alert-info">无匹配记录</div>
          )}
        </div>
      </div>
    </>
  );
}
