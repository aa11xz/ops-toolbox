import { useState } from 'react';
import { Download, Play } from 'lucide-react';
import { cleanStr, downloadBlob } from '../../../platform/excel/excelIo';
import { runInWorker } from '../../../platform/execution/workerRunner';
import type { TaskProgressEvent } from '../../../platform/execution/types';
import { Dropzone } from '../../../platform/ui/Dropzone';
import { ProgressBanner } from '../../../platform/ui/ProgressBanner';
import { useToast } from '../../../platform/ui/ToastContext';
import type { TotalSheetCandidate } from '../core/scanner';
import type { FixedBaseResult } from '../core/fixedBaseAppendEngine';
import type { LogisticsWorkerResponse } from '../worker';

function createLogisticsWorker() {
  return new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
}

export function Mode2Panel() {
  const { pushToast } = useToast();
  const [subMode, setSubMode] = useState<'initial' | 'append'>('initial');
  const [baseFile, setBaseFile] = useState<File | null>(null);
  const [dailyFile, setDailyFile] = useState<File | null>(null);
  const [candidates, setCandidates] = useState<TotalSheetCandidate[]>([]);
  const [totalSheetOverride, setTotalSheetOverride] = useState<string>('');
  const [strict28, setStrict28] = useState(false);
  const [progress, setProgress] = useState<TaskProgressEvent | null>(null);
  const [output, setOutput] = useState<{
    result: FixedBaseResult;
    baseSha256: string;
    dailySha256: string;
    downloadBuffer: ArrayBuffer;
    downloadFilename: string;
  } | null>(null);
  const [previewTab, setPreviewTab] = useState<'merged' | 'conflict' | 'unmatched'>('merged');

  const handleSelectBase = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setBaseFile(f);
    setOutput(null);
    if (subMode === 'initial') {
      try {
        const buf = await f.arrayBuffer();
        const res = await runInWorker<unknown, LogisticsWorkerResponse>(
          createLogisticsWorker,
          { kind: 'inspectTotal', buffer: buf },
          undefined,
          [buf],
        );
        if (res.kind === 'inspectTotalResult') {
          setCandidates(res.candidates);
          setTotalSheetOverride(res.candidates[0]?.sheet ?? '');
          if (res.candidates.length === 0) {
            pushToast('未在底表中找到含“运单号”的工作表', 'err');
          } else {
            pushToast(`已智能推荐主工作表：${res.candidates[0].sheet}`, 'ok');
          }
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '读取底表失败', 'err');
      }
    }
  };

  const handleRun = async () => {
    if (!baseFile || !dailyFile) {
      pushToast('请先分别上传底表文件与单日面单文件', 'err');
      return;
    }
    try {
      const [baseBuffer, dailyBuffer] = await Promise.all([
        baseFile.arrayBuffer(),
        dailyFile.arrayBuffer(),
      ]);
      const res = await runInWorker<unknown, LogisticsWorkerResponse>(
        createLogisticsWorker,
        {
          kind: 'runMode2',
          subMode,
          baseBuffer,
          dailyBuffer,
          dailyFileName: dailyFile.name,
          totalSheetOverride: subMode === 'initial' ? totalSheetOverride : undefined,
          strict28Columns: strict28,
        },
        setProgress,
        [baseBuffer, dailyBuffer],
      );
      if (res.kind === 'mode2Result') {
        setOutput(res);
        setProgress(null);
        pushToast('固定底表逐日合并完成！', 'ok');
      }
    } catch (err) {
      setProgress(null);
      pushToast(err instanceof Error ? err.message : '合并执行失败', 'err');
    }
  };

  const downloadExcel = () => {
    if (!output) return;
    downloadBlob(
      new Blob([output.downloadBuffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      output.downloadFilename,
    );
  };

  const downloadReportJson = () => {
    if (!output) return;
    const payload = {
      ...output.result.report,
      baseSha256: output.baseSha256,
      dailySha256: output.dailySha256,
      generatedAt: new Date().toISOString(),
    };
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `运行审计报告_${Date.now()}.json`,
    );
  };

  return (
    <>
      <div className="alert alert-ok">
        <div>
          <strong>固定底表安全保护（原 B4 核心能力）：</strong>
          <span>
            ① 严格保留底表全部行数与列结构；② 「继续追加」绝不覆盖已有单日区域数据；③ 重复或冲突运单号自动隔离记入「重复冲突」表。
          </span>
        </div>
      </div>

      <ProgressBanner progress={progress} />

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">选择固定底表续填方式并上传文件</h2>
            <div className="card-sub">支持 2.8 万行以上月度总表在浏览器本地后台快速合并</div>
          </div>
          <div className="mode-switch">
            <button
              className={`mode-btn${subMode === 'initial' ? ' active' : ''}`}
              onClick={() => {
                setSubMode('initial');
                setBaseFile(null);
                setCandidates([]);
                setOutput(null);
              }}
            >
              首次合并（月度总表 + 单日表）
            </button>
            <button
              className={`mode-btn${subMode === 'append' ? ' active' : ''}`}
              onClick={() => {
                setSubMode('append');
                setBaseFile(null);
                setCandidates([]);
                setOutput(null);
              }}
            >
              继续追加（已有合并结果 + 新单日表）
            </button>
          </div>
        </div>

        <div className="form-grid" style={{ marginBottom: 14 }}>
          <div>
            <label className="field-label">
              {subMode === 'initial' ? '1. 上传月度总账单 (.xlsx)' : '1. 上传已有合并结果 (.xlsx)'}
            </label>
            <Dropzone
              accept=".xlsx,.xls"
              multiple={false}
              title={baseFile ? baseFile.name : '点击或拖入底表 Excel'}
              subtitle={baseFile ? '已就绪（点击可替换）' : '保留原表行顺序不新增列'}
              onFiles={handleSelectBase}
            />
          </div>
          <div>
            <label className="field-label">2. 上传单日面单表 (.xlsx)</label>
            <Dropzone
              accept=".xlsx,.xls"
              multiple={false}
              title={dailyFile ? dailyFile.name : '点击或拖入单日面单 Excel'}
              subtitle={dailyFile ? '已就绪（点击可替换）' : '自动扫描全部含“运单号”工作表'}
              onFiles={(fs) => {
                if (fs[0]) {
                  setDailyFile(fs[0]);
                  setOutput(null);
                }
              }}
            />
          </div>
        </div>

        <div className="form-grid" style={{ marginBottom: 14 }}>
          {subMode === 'initial' && (
            <div>
              <label className="field-label">总表主工作表（已按权重智能推荐）</label>
              <select
                className="select"
                value={totalSheetOverride}
                onChange={(e) => setTotalSheetOverride(e.target.value)}
                disabled={candidates.length === 0}
              >
                {candidates.length === 0 ? (
                  <option value="">请先上传月度总账单</option>
                ) : (
                  candidates.map((c) => (
                    <option key={c.sheet} value={c.sheet}>
                      {c.sheet}（评分 {c.score} · {c.headers.length} 列 · 约 {c.rows} 行）
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          <div>
            <label className="field-label">单日表列结构校验方式</label>
            <select
              className="select"
              value={strict28 ? 'strict' : 'auto'}
              onChange={(e) => setStrict28(e.target.value === 'strict')}
            >
              <option value="auto">按表头列名自动对齐校验（推荐 · 抗列数变化）</option>
              <option value="strict">严格 28 列校验（兼容旧版固定格式）</option>
            </select>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button className="btn btn-primary" onClick={handleRun} disabled={!baseFile || !dailyFile}>
            <Play size={15} />
            执行固定底表{subMode === 'initial' ? '首次合并' : '增量续填'}
          </button>
        </div>
      </div>

      {output && (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">底表总行数</div>
              <div className="kpi-value mono">{output.result.report.metrics.totalRows}</div>
              <div className="kpi-note">总列数 {output.result.report.metrics.mergedColumns}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">本次成功填入</div>
              <div className="kpi-value mono" style={{ color: 'var(--ok-text)' }}>
                {output.result.report.metrics.matchedOrFilled}
              </div>
              <div className="kpi-note">仅按运单号精确匹配</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">未匹配 / 无运单号</div>
              <div className="kpi-value mono">
                {output.result.report.metrics.unmatched} / {output.result.report.metrics.noWaybill}
              </div>
              <div className="kpi-note">已写入「未匹配数据」表</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">重复 / 冲突隔离数</div>
              <div className="kpi-value mono" style={{ color: 'var(--warn-text)' }}>
                {output.result.report.metrics.conflicts}
              </div>
              <div className="kpi-note">未覆盖已有单日区域</div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">合并结果预览与导出</h2>
                <div className="card-sub">灰色表头为底表区域，黄色表头为单日面单区域</div>
              </div>
              <div className="btn-group btn-group-mobile-full">
                <button className="btn btn-sm" onClick={downloadReportJson}>
                  导出审计报告 JSON
                </button>
                <button className="btn btn-sm btn-success" onClick={downloadExcel}>
                  <Download size={14} />
                  导出 4-Sheet Excel
                </button>
              </div>
            </div>

            <div className="tabs">
              <button
                className={`tab-btn${previewTab === 'merged' ? ' active' : ''}`}
                onClick={() => setPreviewTab('merged')}
              >
                合并结果 (预览前 100 行)
              </button>
              <button
                className={`tab-btn${previewTab === 'conflict' ? ' active' : ''}`}
                onClick={() => setPreviewTab('conflict')}
              >
                重复冲突 ({output.result.issueRows.length})
              </button>
              <button
                className={`tab-btn${previewTab === 'unmatched' ? ' active' : ''}`}
                onClick={() => setPreviewTab('unmatched')}
              >
                未匹配数据 ({output.result.unmatchedRows.length})
              </button>
            </div>

            {previewTab === 'merged' && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {output.result.mergedHeaders.slice(0, 12).map((h, i) => (
                        <th
                          key={i}
                          className={
                            i < output.result.totalColumnCount ? 'b4-master' : 'b4-daily'
                          }
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {output.result.mergedRows.slice(0, 100).map((row, rIdx) => (
                      <tr key={rIdx}>
                        {output.result.mergedHeaders.slice(0, 12).map((_, cIdx) => (
                          <td key={cIdx} className="mono">
                            {cleanStr(row[cIdx])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {previewTab === 'conflict' && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>批次</th>
                      <th>问题类型</th>
                      <th>来源</th>
                      <th>运单号</th>
                      <th>总表行号</th>
                      <th>单日表行号</th>
                      <th>原因</th>
                      <th>详细说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {output.result.issueRows.slice(0, 100).map((row, rIdx) => (
                      <tr key={rIdx} className="row-warn">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className={cIdx === 3 ? 'mono' : ''}>
                            {cleanStr(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                    {output.result.issueRows.length === 0 && (
                      <tr>
                        <td colSpan={8} style={{ textAlign: 'center', padding: 20, color: 'var(--text-muted)' }}>
                          本次无重复冲突记录
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {previewTab === 'unmatched' && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {output.result.unmatchedHeaders.slice(0, 8).map((h, i) => (
                        <th key={i}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {output.result.unmatchedRows.slice(0, 100).map((row, rIdx) => (
                      <tr key={rIdx}>
                        {output.result.unmatchedHeaders.slice(0, 8).map((_, cIdx) => (
                          <td key={cIdx} className={cIdx === 4 ? 'mono' : ''}>
                            {cleanStr(row[cIdx])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
