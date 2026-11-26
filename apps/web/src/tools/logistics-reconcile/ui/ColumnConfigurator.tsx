import { useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import {
  TABLE_A,
  TABLE_B,
  TABLE_C,
  type AggType,
  type LogisticsConfig,
  type TableColumnSpec,
  type TableRoleName,
} from '../schema';

interface ColumnConfiguratorProps {
  config: LogisticsConfig;
  onChange: (next: LogisticsConfig) => void;
  onOpenJson: () => void;
}

const TAB_LABELS: Array<{ key: TableRoleName; label: string }> = [
  { key: TABLE_A, label: 'A表 · 包裹中心导出' },
  { key: TABLE_B, label: 'B表 · 售后单' },
  { key: TABLE_C, label: 'C表 · 退回表' },
];

const AGG_OPTIONS: Array<{ value: AggType; label: string }> = [
  { value: 'join', label: 'join (去重拼接)' },
  { value: 'sum', label: 'sum (数值求和)' },
  { value: 'sum_refunded', label: 'sum_refunded (仅退款成功金额)' },
  { value: 'first', label: 'first (首条非空)' },
  { value: 'last', label: 'last (末条非空)' },
  { value: 'min', label: 'min (最小值)' },
  { value: 'max', label: 'max (最大值)' },
  { value: 'count', label: 'count (非空计数)' },
  { value: 'nunique', label: 'nunique (去重计数)' },
];

export function ColumnConfigurator({
  config,
  onChange,
  onOpenJson,
}: ColumnConfiguratorProps) {
  const [activeTab, setActiveTab] = useState<TableRoleName>(TABLE_A);
  const cols = config.tables[activeTab].columns;

  const updateCols = (updater: (list: TableColumnSpec[]) => TableColumnSpec[]) => {
    const next = structuredClone(config);
    next.tables[activeTab].columns = updater(next.tables[activeTab].columns);
    onChange(next);
  };

  const toggleAll = (keep: boolean) => {
    updateCols((list) => list.map((c) => ({ ...c, keep })));
  };

  const moveCol = (idx: number, dir: -1 | 1) => {
    updateCols((list) => {
      const target = idx + dir;
      if (target < 0 || target >= list.length) return list;
      const copy = [...list];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      return copy;
    });
  };

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">可视化列配置器（勾选保留、改名、排序、聚合规则）</h2>
          <div className="card-sub">
            即使隐藏「售后状态」等列，系统仍会独立计算售后元数据，确保退回异常判定 100% 准确
          </div>
        </div>
        <div className="btn-group">
          <button className="btn btn-sm" onClick={() => toggleAll(true)}>
            全选当前表
          </button>
          <button className="btn btn-sm" onClick={() => toggleAll(false)}>
            全不选
          </button>
          <button className="btn btn-sm" onClick={onOpenJson}>
            方案 / JSON 兼容
          </button>
        </div>
      </div>

      <div className="tabs" role="tablist">
        {TAB_LABELS.map((tab) => {
          const tableCols = config.tables[tab.key].columns;
          const kept = tableCols.filter((c) => c.keep).length;
          return (
            <button
              key={tab.key}
              className={`tab-btn${activeTab === tab.key ? ' active' : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label} ({kept}/{tableCols.length})
            </button>
          );
        })}
      </div>

      {cols.length === 0 ? (
        <div className="alert alert-info">
          <span>请先在步骤 1 上传对应 Excel 文件，系统会自动扫描全部表头、非空率与样例值。</span>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="table-wrap desktop-only-table">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 60 }}>保留</th>
                  <th>原始列名</th>
                  <th>输出别名（留空沿用原名）</th>
                  <th>主表聚合方式</th>
                  <th>非空率</th>
                  <th>样本值</th>
                  <th style={{ width: 96 }}>列顺序</th>
                </tr>
              </thead>
              <tbody>
                {cols.map((col, idx) => (
                  <tr key={col.name}>
                    <td>
                      <input
                        type="checkbox"
                        checked={col.keep}
                        onChange={(e) =>
                          updateCols((list) =>
                            list.map((c, i) =>
                              i === idx ? { ...c, keep: e.target.checked } : c,
                            ),
                          )
                        }
                      />
                    </td>
                    <td>
                      <strong>{col.name}</strong>
                    </td>
                    <td>
                      <input
                        className="input input-sm"
                        placeholder={col.name}
                        value={col.alias}
                        onChange={(e) =>
                          updateCols((list) =>
                            list.map((c, i) =>
                              i === idx ? { ...c, alias: e.target.value } : c,
                            ),
                          )
                        }
                      />
                    </td>
                    <td>
                      <select
                        className="select select-sm"
                        value={col.agg}
                        onChange={(e) =>
                          updateCols((list) =>
                            list.map((c, i) =>
                              i === idx ? { ...c, agg: e.target.value as AggType } : c,
                            ),
                          )
                        }
                      >
                        {AGG_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="mono">{col.non_empty_rate ?? '—'}</td>
                    <td className="mono" style={{ color: 'var(--text-muted)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {col.sample || '—'}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          className="btn btn-sm"
                          disabled={idx === 0}
                          onClick={() => moveCol(idx, -1)}
                          title="上移"
                        >
                          <ArrowUp size={13} />
                        </button>
                        <button
                          className="btn btn-sm"
                          disabled={idx === cols.length - 1}
                          onClick={() => moveCol(idx, 1)}
                          title="下移"
                        >
                          <ArrowDown size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile Stacked Cards */}
          <div className="mobile-cards">
            {cols.map((col, idx) => (
              <div key={col.name} className="mobile-card-item">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                    <input
                      type="checkbox"
                      style={{ width: 18, height: 18 }}
                      checked={col.keep}
                      onChange={(e) =>
                        updateCols((list) =>
                          list.map((c, i) =>
                            i === idx ? { ...c, keep: e.target.checked } : c,
                          ),
                        )
                      }
                    />
                    {col.name}
                  </label>
                  <span className="badge badge-neutral mono">非空 {col.non_empty_rate ?? '—'}</span>
                </div>
                {col.sample && (
                  <div className="card-sub mono" style={{ wordBreak: 'break-all' }}>
                    样例：{col.sample}
                  </div>
                )}
                <div className="form-grid" style={{ gap: 8 }}>
                  <input
                    className="input"
                    placeholder={`别名（默认：${col.name}）`}
                    value={col.alias}
                    onChange={(e) =>
                      updateCols((list) =>
                        list.map((c, i) =>
                          i === idx ? { ...c, alias: e.target.value } : c,
                        ),
                      )
                    }
                  />
                  <select
                    className="select"
                    value={col.agg}
                    onChange={(e) =>
                      updateCols((list) =>
                        list.map((c, i) =>
                          i === idx ? { ...c, agg: e.target.value as AggType } : c,
                        ),
                      )
                    }
                  >
                    {AGG_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-sm" style={{ flex: 1 }} disabled={idx === 0} onClick={() => moveCol(idx, -1)}>
                    上移
                  </button>
                  <button className="btn btn-sm" style={{ flex: 1 }} disabled={idx === cols.length - 1} onClick={() => moveCol(idx, 1)}>
                    下移
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
