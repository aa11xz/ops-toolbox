import { useMemo, useState } from 'react';
import { Download, Play, X } from 'lucide-react';
import { cleanStr, downloadBlob } from '../../../platform/excel/excelIo';
import { Dropzone } from '../../../platform/ui/Dropzone';
import type { ShopTwoInOneResult } from '../core/twoInOneEngine';
import { TABLE_C, type LogisticsConfig } from '../schema';

interface CompareFileChip {
  id: string;
  name: string;
  shop: string;
  rowCount: number;
}

interface Mode1CompareViewProps {
  config: LogisticsConfig;
  compareFiles: CompareFileChip[];
  onAddCompareFiles: (files: File[]) => void;
  onRemoveFile: (id: string) => void;
  onChangeConfig: (next: LogisticsConfig) => void;
  onRunCompare: () => void;
  compareResult: {
    shopResults: ShopTwoInOneResult[];
    downloadBuffer: ArrayBuffer;
    downloadFilename: string;
    isZip: boolean;
  } | null;
  onBackToMerge: () => void;
}

export function Mode1CompareView({
  config,
  compareFiles,
  onAddCompareFiles,
  onRemoveFile,
  onChangeConfig,
  onRunCompare,
  compareResult,
  onBackToMerge,
}: Mode1CompareViewProps) {
  const [selectedShopIdx, setSelectedShopIdx] = useState(0);
  const [statusFilter, setStatusFilter] = useState<'全部' | '异常' | '关注' | '正常'>('全部');
  const [searchQuery, setSearchQuery] = useState('');

  const cCols = config.tables[TABLE_C].columns;
  const activeShop = compareResult?.shopResults[selectedShopIdx] ?? compareResult?.shopResults[0];

  const previewData = useMemo(() => {
    if (!activeShop) {
      return {
        headers: [] as string[],
        rows: [] as (string | number | null | undefined)[][],
        zones: { sysCount: 0, cCount: 0, aCount: 0, bCount: 0 },
      };
    }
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
      if (q) return row.some((cell) => cleanStr(cell).toLowerCase().includes(q));
      return true;
    });

    const revRows =
      statusFilter === '全部' || statusFilter === '异常'
        ? activeShop.anomalyRows.filter((row) => {
            const conc = concIdx >= 0 ? cleanStr(row[concIdx]) : '';
            if (!conc.startsWith('反向差异：')) return false;
            if (q) return row.some((cell) => cleanStr(cell).toLowerCase().includes(q));
            return true;
          })
        : [];

    return { headers, rows: [...revRows, ...rows], zones: activeShop.returnZones };
  }, [activeShop, statusFilter, searchQuery]);

  const handleDownload = () => {
    if (!compareResult) return;
    const mime = compareResult.isZip
      ? 'application/zip'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    downloadBlob(
      new Blob([compareResult.downloadBuffer], { type: mime }),
      compareResult.downloadFilename,
    );
  };

  const labelA = config.tableLabels.A || '表 A';
  const labelB = config.tableLabels.B || '表 B';
  const labelC = config.tableLabels.C || '表 C（比对表）';

  const { sysCount, cCount = 0, aCount, bCount } = previewData.zones;
  const cStart = sysCount;
  const aStart = sysCount + cCount;
  const bStart = aStart + aCount;

  const zoneClassOf = (colIdx: number) => {
    if (colIdx < cStart) return 'col-zone-sys';
    if (colIdx < aStart) return colIdx === cStart ? 'col-zone-c col-boundary-c' : 'col-zone-c';
    if (colIdx < bStart) return colIdx === aStart ? 'col-zone-a col-boundary-a' : 'col-zone-a';
    return colIdx === bStart ? 'col-zone-b col-boundary-b' : 'col-zone-b';
  };

  const cellBoundaryOf = (colIdx: number) => {
    if (colIdx === cStart && cCount > 0) return 'col-boundary-c';
    if (colIdx === aStart && aCount > 0) return 'col-boundary-a';
    if (colIdx === bStart && bCount > 0) return 'col-boundary-b';
    return '';
  };

  const concColIdx = previewData.headers.indexOf('比对结论');

  return (
    <>
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">第 4 步：上传第 3 张表（如退回表）进行异常核对</h2>
            <div className="card-sub">
              系统会拿第 3 步合并好的结果，逐单核查是否漏登记、漏售后或存在反向差异
            </div>
          </div>
          <div className="btn-group btn-group-mobile-full">
            <button className="btn btn-sm" onClick={onBackToMerge}>
              返回第 3 步合并结果
            </button>
            <button
              className="btn btn-sm btn-primary"
              onClick={onRunCompare}
              disabled={compareFiles.length === 0}
            >
              <Play size={13} />
              开始比对异常
            </button>
          </div>
        </div>

        <div className="form-grid" style={{ marginBottom: 12 }}>
          <div>
            <label className="field-label">第 3 张表名称（可自定义）</label>
            <input
              className="input"
              value={config.tableLabels.C}
              onChange={(e) => {
                const next = structuredClone(config);
                next.tableLabels.C = e.target.value;
                onChangeConfig(next);
              }}
            />
          </div>
          <div>
            <label className="field-label">第 3 张表用哪一列对齐单号</label>
            <select
              className="select"
              value={
                Array.isArray(config.merge.compare_key)
                  ? config.merge.compare_key[0]
                  : config.merge.compare_key
              }
              onChange={(e) => {
                const next = structuredClone(config);
                next.merge.compare_key = e.target.value;
                onChangeConfig(next);
              }}
            >
              {(cCols.length > 0 ? cCols.map((c) => c.name) : ['订单编号', '运单号']).map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </div>
        </div>

        <Dropzone
          accept=".xlsx,.xls"
          multiple
          title={`点击上传或拖入 ${labelC} (.xlsx)`}
          subtitle="直接传进来的文件会直接归类为第 3 张核对表，不要求文件名必须包含特定字眼"
          onFiles={onAddCompareFiles}
        />

        {compareFiles.length > 0 && (
          <div className="file-grid">
            {compareFiles.map((f) => (
              <div key={f.id} className="file-chip">
                <div className="file-chip-top">
                  <span className="file-name" title={f.name}>
                    {f.name}
                  </span>
                  <button
                    className="btn btn-sm btn-danger"
                    style={{ minHeight: 28, padding: '2px 8px' }}
                    onClick={() => onRemoveFile(f.id)}
                    title="移除该文件"
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="card-sub mono">
                  分组：{f.shop} · {f.rowCount} 行
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {compareResult && activeShop && (
        <>
          {compareResult.shopResults.length > 1 && (
            <div className="filter-pills" style={{ marginBottom: 12 }}>
              {compareResult.shopResults.map((sr, i) => (
                <button
                  key={sr.shop}
                  className={`pill${i === selectedShopIdx ? ' active' : ''}`}
                  onClick={() => setSelectedShopIdx(i)}
                >
                  分组：{sr.shop}
                </button>
              ))}
            </div>
          )}

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">第 3 张表记录数</div>
              <div className="kpi-value mono">{activeShop.stats.retRows}</div>
              <div className="kpi-note">唯一对齐单号 {activeShop.stats.retUniqueKeys} 个</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">需人工核查异常/关注</div>
              <div className="kpi-value mono" style={{ color: 'var(--err-text)' }}>
                {activeShop.stats.anomalyTotal}
              </div>
              <div className="kpi-note">含反向差异 {activeShop.stats.reverseOnlyIn2in1Ret} 条</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">退款成功商品金额</div>
              <div className="kpi-value mono" style={{ color: 'var(--ok-text)' }}>
                ¥ {activeShop.stats.retRefundedGoodsAmount.toFixed(2)}
              </div>
              <div className="kpi-note">按唯一单号去重统计</div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">比对异常核查与完整报告导出</h2>
                <div className="card-sub">
                  红色=急需人工核查，黄色=建议关注，绿色=正常已闭环；表头同样按来源分色加粗分隔
                </div>
              </div>
              <button className="btn btn-sm btn-success" onClick={handleDownload}>
                <Download size={14} />
                下载完整 5 合 1 核对报告 ({compareResult.isZip ? 'ZIP' : 'Excel'})
              </button>
            </div>

            <div className="zone-legend">
              <span className="zone-legend-item">
                <span className="zone-swatch" style={{ background: '#E2E8F0' }} />
                系统比对结论
              </span>
              {cCount > 0 && (
                <span className="zone-legend-item">
                  <span className="zone-swatch" style={{ background: '#EDE9FE', borderColor: '#7C3AED' }} />
                  {labelC}（紫色分隔）
                </span>
              )}
              {aCount > 0 && (
                <span className="zone-legend-item">
                  <span className="zone-swatch" style={{ background: '#DBEAFE', borderColor: '#1D4ED8' }} />
                  {labelA}（蓝色分隔）
                </span>
              )}
              {bCount > 0 && (
                <span className="zone-legend-item">
                  <span className="zone-swatch" style={{ background: '#FEF3C7', borderColor: '#D97706' }} />
                  {labelB}（橙色分隔）
                </span>
              )}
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
                placeholder="搜索单号 / 结论..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            {/* Desktop Table */}
            <div className="table-wrap desktop-only-table">
              <table>
                <thead>
                  <tr>
                    {sysCount > 0 && (
                      <th colSpan={sysCount} className="col-banner-sys">
                        核对结论区
                      </th>
                    )}
                    {cCount > 0 && (
                      <th colSpan={cCount} className="col-banner-c col-boundary-c">
                        {labelC}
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
                    {previewData.headers.map((h, i) => (
                      <th key={i} className={zoneClassOf(i)}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {previewData.rows.slice(0, 150).map((row, rIdx) => {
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
                        {previewData.headers.map((_, cIdx) => (
                          <td
                            key={cIdx}
                            className={`${cIdx === 0 ? 'mono ' : ''}${cellBoundaryOf(cIdx)}`}
                            style={{ whiteSpace: 'nowrap', maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' }}
                          >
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
                      <td
                        colSpan={Math.max(1, previewData.headers.length)}
                        style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}
                      >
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
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong className="mono">{cleanStr(row[0])}</strong>
                      <span className="badge badge-neutral">{cleanStr(row[1])}</span>
                    </div>
                    {conc && <span className={`badge badge-${kind}`}>{conc}</span>}
                  </div>
                );
              })}
              {previewData.rows.length === 0 && <div className="alert alert-info">无匹配记录</div>}
            </div>
          </div>
        </>
      )}
    </>
  );
}
