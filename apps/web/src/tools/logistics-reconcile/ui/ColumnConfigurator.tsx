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
  showTableC?: boolean;
  onChange: (next: LogisticsConfig) => void;
  onOpenJson: () => void;
}

const AGG_OPTIONS: Array<{ value: AggType; label: string }> = [
  { value: 'join', label: '合并文字（自动去重）' },
  { value: 'sum', label: '金额 / 数字相加' },
  { value: 'sum_refunded', label: '仅相加“退款成功”的金额' },
  { value: 'first', label: '只取第一条内容' },
  { value: 'last', label: '只取最后一条内容' },
  { value: 'min', label: '取最早 / 最小值' },
  { value: 'max', label: '取最晚 / 最大值' },
  { value: 'count', label: '统计有几条记录' },
  { value: 'nunique', label: '统计有几种不同内容' },
];

export function ColumnConfigurator({
  config,
  showTableC = false,
  onChange,
  onOpenJson,
}: ColumnConfiguratorProps) {
  const [activeTab, setActiveTab] = useState<TableRoleName>(TABLE_A);
  const currentTab = !showTableC && activeTab === TABLE_C ? TABLE_A : activeTab;
  const cols = config.tables[currentTab].columns;

  const tabs: Array<{ key: TableRoleName; label: string }> = [
    { key: TABLE_A, label: config.tableLabels.A || '表 A（左侧主表）' },
    { key: TABLE_B, label: config.tableLabels.B || '表 B（右侧关联表）' },
    ...(showTableC ? [{ key: TABLE_C, label: config.tableLabels.C || '表 C（比对表）' }] : []),
  ];

  const updateCols = (updater: (list: TableColumnSpec[]) => TableColumnSpec[]) => {
    const next = structuredClone(config);
    next.tables[currentTab].columns = updater(next.tables[currentTab].columns);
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
          <h2 className="card-title">选择要保留的列、修改导出列名、调整前后顺序</h2>
          <div className="card-sub">
            勾选需要的列即可（未勾选的列不会出现在导出表中）；如果同一个单号有多条记录，可设置如何合并显示
          </div>
        </div>
        <div className="btn-group">
          <button className="btn btn-sm" onClick={() => toggleAll(true)}>
            全选本表
          </button>
          <button className="btn btn-sm" onClick={() => toggleAll(false)}>
            全不选
          </button>
          <button className="btn btn-sm" onClick={onOpenJson}>
            保存 / 导入方案
          </button>
        </div>
      </div>

      <div className="tabs" role="tablist">
        {tabs.map((tab) => {
          const tableCols = config.tables[tab.key].columns;
          const kept = tableCols.filter((c) => c.keep).length;
          return (
            <button
              key={tab.key}
              className={`tab-btn${currentTab === tab.key ? ' active' : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label} ({kept}/{tableCols.length})
            </button>
          );
        })}
      </div>

      {cols.length === 0 ? (
        <div className="alert alert-info">
          <span>该表格尚未上传文件，请先返回第 1 步上传对应的 Excel 文件。</span>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="table-wrap desktop-only-table">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 60 }}>保留</th>
                  <th>原表列名</th>
                  <th>导出列名（留空按原名）</th>
                  <th>同单号多条时怎么处理</th>
                  <th>填写完整度</th>
                  <th>参考样例（仅内存预览）</th>
                  <th style={{ width: 96 }}>前后顺序</th>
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
                    <td
                      className="mono"
                      style={{
                        color: 'var(--text-muted)',
                        maxWidth: 200,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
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

          {/* Mobile Cards */}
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
                  <span className="badge badge-neutral mono">完整度 {col.non_empty_rate ?? '—'}</span>
                </div>
                {col.sample && (
                  <div className="card-sub mono" style={{ wordBreak: 'break-all' }}>
                    样例：{col.sample}
                  </div>
                )}
                <div className="form-grid" style={{ gap: 8 }}>
                  <input
                    className="input"
                    placeholder={`导出列名（默认：${col.name}）`}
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
