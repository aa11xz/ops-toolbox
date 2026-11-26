import { useMemo, useState } from 'react';
import { ArrowRight, Download } from 'lucide-react';
import { cleanStr, downloadBlob } from '../../../platform/excel/excelIo';
import type { ShopTwoInOneResult } from '../core/twoInOneEngine';
import type { TableDisplayLabels } from '../schema';

interface Mode1MergePreviewProps {
  shopResults: ShopTwoInOneResult[];
  downloadBuffer: ArrayBuffer;
  downloadFilename: string;
  isZip: boolean;
  tableLabels: TableDisplayLabels;
  onBackToConfig: () => void;
  onGoToCompare: () => void;
}

export function Mode1MergePreview({
  shopResults,
  downloadBuffer,
  downloadFilename,
  isZip,
  tableLabels,
  onBackToConfig,
  onGoToCompare,
}: Mode1MergePreviewProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [sheetTab, setSheetTab] = useState<'master' | 'detail'>('master');
  const [searchQuery, setSearchQuery] = useState('');

  const activeShop = shopResults[selectedIdx] ?? shopResults[0];

  const view = useMemo(() => {
    if (!activeShop) {
      return {
        headers: [] as string[],
        rows: [] as (string | number | null | undefined)[][],
        zones: { sysCount: 0, aCount: 0, bCount: 0 },
      };
    }
    const headers = sheetTab === 'master' ? activeShop.masterHeaders : activeShop.detailHeaders;
    const rawRows = sheetTab === 'master' ? activeShop.masterRows : activeShop.detailRows;
    const zones = sheetTab === 'master' ? activeShop.masterZones : activeShop.detailZones;
    const q = searchQuery.trim().toLowerCase();
    const rows = q
      ? rawRows.filter((row) => row.some((cell) => cleanStr(cell).toLowerCase().includes(q)))
      : rawRows;
    return { headers, rows, zones };
  }, [activeShop, sheetTab, searchQuery]);

  if (!activeShop) return null;

  const handleDownload = () => {
    const mime = isZip
      ? 'application/zip'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    downloadBlob(new Blob([downloadBuffer], { type: mime }), downloadFilename);
  };

  const labelA = tableLabels.A || '表 A（左侧主表）';
  const labelB = tableLabels.B || '表 B（右侧关联表）';

  const { sysCount, aCount, bCount } = view.zones;
  const aStart = sysCount;
  const bStart = sysCount + aCount;

  const zoneClassOf = (colIdx: number) => {
    if (colIdx < aStart) return 'col-zone-sys';
    if (colIdx < bStart) return colIdx === aStart ? 'col-zone-a col-boundary-a' : 'col-zone-a';
    return colIdx === bStart ? 'col-zone-b col-boundary-b' : 'col-zone-b';
  };

  const cellBoundaryClassOf = (colIdx: number) => {
    if (colIdx === aStart && aCount > 0) return 'col-boundary-a';
    if (colIdx === bStart && bCount > 0) return 'col-boundary-b';
    return '';
  };

  return (
    <>
      {shopResults.length > 1 && (
        <div className="filter-pills" style={{ marginBottom: 12 }}>
          {shopResults.map((sr, i) => (
            <button
              key={sr.shop}
              className={`pill${i === selectedIdx ? ' active' : ''}`}
              onClick={() => setSelectedIdx(i)}
            >
              分组：{sr.shop}
            </button>
          ))}
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">合并后总唯一单号数</div>
          <div className="kpi-value mono">{activeShop.stats.masterTotalKeys}</div>
          <div className="kpi-note">一单一行汇总</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">两张表都对上</div>
          <div className="kpi-value mono" style={{ color: 'var(--ok-text)' }}>
            {activeShop.stats.bothMatched}
          </div>
          <div className="kpi-note">信息已成功横向拼合</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">仅 {labelA} 有</div>
          <div className="kpi-value mono">{activeShop.stats.onlyLeft}</div>
          <div className="kpi-note">另一张表未找到此单号</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">仅 {labelB} 有</div>
          <div className="kpi-value mono">{activeShop.stats.onlyRight}</div>
          <div className="kpi-note">明细表共 {activeShop.stats.detailTotalRows} 行</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">第 3 步：预览合并结果 & 直接导出两表合并 Excel</h2>
            <div className="card-sub">
              如果只需把两张表合在一起，这里可以直接下载结果；如需再比对第 3 张表（如退回表），请点击“下一步去比对第 3 张表”
            </div>
          </div>
          <div className="btn-group btn-group-mobile-full">
            <button className="btn btn-sm" onClick={onBackToConfig}>
              返回修改列配置
            </button>
            <button className="btn btn-sm btn-success" onClick={handleDownload}>
              <Download size={14} />
              直接下载合并表 ({isZip ? 'ZIP' : 'Excel'})
            </button>
            <button className="btn btn-sm btn-primary" onClick={onGoToCompare}>
              下一步：比对第 3 张表
              <ArrowRight size={14} />
            </button>
          </div>
        </div>

        <div className="zone-legend">
          <span className="zone-legend-item">
            <span className="zone-swatch" style={{ background: '#E2E8F0' }} />
            系统核对列（{sysCount} 列）
          </span>
          <span className="zone-legend-item">
            <span className="zone-swatch" style={{ background: '#DBEAFE', borderColor: '#1D4ED8' }} />
            来自 {labelA}（{aCount} 列 · 蓝色分隔线）
          </span>
          <span className="zone-legend-item">
            <span className="zone-swatch" style={{ background: '#FEF3C7', borderColor: '#D97706' }} />
            来自 {labelB}（{bCount} 列 · 橙色分隔线）
          </span>
          <span style={{ color: 'var(--text-muted)', marginLeft: 'auto', fontSize: 12 }}>
            提示：下载的 Excel 内也已同步用双色表头 + 粗竖线分隔两张表
          </span>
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
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button
              className={`tab-btn${sheetTab === 'master' ? ' active' : ''}`}
              onClick={() => setSheetTab('master')}
            >
              一单一行汇总表 ({activeShop.masterRows.length})
            </button>
            <button
              className={`tab-btn${sheetTab === 'detail' ? ' active' : ''}`}
              onClick={() => setSheetTab('detail')}
            >
              完整明细表 ({activeShop.detailRows.length})
            </button>
          </div>

          <input
            className="input"
            style={{ maxWidth: 280 }}
            placeholder="搜索单号或任意关键字..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {/* Desktop 2-Row Partitioned Table */}
        <div className="table-wrap desktop-only-table">
          <table>
            <thead>
              <tr>
                {sysCount > 0 && (
                  <th colSpan={sysCount} className="col-banner-sys">
                    系统核对区
                  </th>
                )}
                {aCount > 0 && (
                  <th colSpan={aCount} className="col-banner-a col-boundary-a">
                    {labelA}
                  </th>
                )}
                {bCount > 0 && (
                  <th colSpan={bCount} className="col-banner-b col-boundary-b">
                    {labelB}
                  </th>
                )}
              </tr>
              <tr>
                {view.headers.map((h, i) => (
                  <th key={i} className={zoneClassOf(i)}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.slice(0, 120).map((row, rIdx) => (
                <tr key={rIdx}>
                  {view.headers.map((_, cIdx) => (
                    <td
                      key={cIdx}
                      className={`${cIdx === 0 ? 'mono ' : ''}${cellBoundaryClassOf(cIdx)}`}
                      style={{ whiteSpace: 'nowrap', maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' }}
                      title={cleanStr(row[cIdx])}
                    >
                      {cleanStr(row[cIdx])}
                    </td>
                  ))}
                </tr>
              ))}
              {view.rows.length === 0 && (
                <tr>
                  <td colSpan={Math.max(1, view.headers.length)} style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}>
                    无匹配记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="mobile-cards">
          {view.rows.slice(0, 80).map((row, rIdx) => (
            <div key={rIdx} className="mobile-card-item">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong className="mono">{cleanStr(row[0]) || '（空单号）'}</strong>
                <span className="badge badge-info">{cleanStr(row[2])}</span>
              </div>
              <div className="mobile-kv">
                <span className="mobile-kv-label" style={{ color: '#1D4ED8', fontWeight: 600 }}>
                  {labelA}
                </span>
                <span style={{ textAlign: 'right' }}>
                  {aCount > 0 ? cleanStr(row[aStart]) || '—' : '—'}
                </span>
              </div>
              <div className="mobile-kv">
                <span className="mobile-kv-label" style={{ color: '#B45309', fontWeight: 600 }}>
                  {labelB}
                </span>
                <span style={{ textAlign: 'right' }}>
                  {bCount > 0 ? cleanStr(row[bStart]) || '—' : '—'}
                </span>
              </div>
            </div>
          ))}
          {view.rows.length === 0 && <div className="alert alert-info">无匹配记录</div>}
        </div>
      </div>
    </>
  );
}
