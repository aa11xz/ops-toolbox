import { useState } from 'react';
import { Copy, Download, FileArchive, Trash2 } from 'lucide-react';
import { downloadBlob } from '../../../platform/excel/excelIo';
import { runInWorker } from '../../../platform/execution/workerRunner';
import type { TaskProgressEvent } from '../../../platform/execution/types';
import { Dropzone } from '../../../platform/ui/Dropzone';
import { SlideDrawer } from '../../../platform/ui/Modal';
import { ProgressBanner } from '../../../platform/ui/ProgressBanner';
import { useToast } from '../../../platform/ui/ToastContext';
import { FIELD_ORDER } from '../core/fieldDefinitions';
import { parseTextList } from '../core/invoiceParser';
import { extractPdfTextItems, NoTextLayerError } from '../core/pdfReader';
import type { ParsedInvoiceRecord } from '../core/invoiceExporter';
import type { InvoiceWorkerResponse } from '../worker';

function createInvoiceWorker() {
  return new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
}

interface SkippedItem {
  pdfName: string;
  reason: string;
}

export default function InvoicePdfPage() {
  const { pushToast } = useToast();
  const [records, setRecords] = useState<ParsedInvoiceRecord[]>([]);
  const [skipped, setSkipped] = useState<SkippedItem[]>([]);
  const [progress, setProgress] = useState<TaskProgressEvent | null>(null);
  const [activeRecord, setActiveRecord] = useState<ParsedInvoiceRecord | null>(null);

  const handleFiles = async (files: File[]) => {
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name));
    if (pdfs.length === 0) {
      pushToast('请选择 .pdf 电子发票文件', 'err');
      return;
    }

    const okList: ParsedInvoiceRecord[] = [];
    const skipList: SkippedItem[] = [];

    for (let i = 0; i < pdfs.length; i++) {
      const f = pdfs[i];
      setProgress({
        phase: 'reading',
        percent: Math.round(((i + 0.5) / pdfs.length) * 100),
        message: `正在解析 (${i + 1}/${pdfs.length})：${f.name}`,
      });
      try {
        const buf = await f.arrayBuffer();
        const items = await extractPdfTextItems(buf, f.name);
        const fields = parseTextList(items);
        okList.push({ pdfName: f.name, fields });
      } catch (err) {
        if (err instanceof NoTextLayerError) {
          skipList.push({ pdfName: f.name, reason: err.message });
        } else {
          skipList.push({
            pdfName: f.name,
            reason: err instanceof Error ? err.message : 'PDF 解析失败',
          });
        }
      }
    }

    setRecords((prev) => [...prev, ...okList]);
    setSkipped((prev) => [...prev, ...skipList]);
    setProgress(null);
    pushToast(
      `解析完成：成功 ${okList.length} 份${skipList.length > 0 ? `，跳过 ${skipList.length} 份` : ''}`,
      okList.length > 0 ? 'ok' : 'err',
    );
  };

  const handleExport = async (kind: 'exportMerged' | 'exportZip') => {
    if (records.length === 0) {
      pushToast('请先上传并解析电子发票 PDF', 'err');
      return;
    }
    try {
      const res = await runInWorker<unknown, InvoiceWorkerResponse>(
        createInvoiceWorker,
        { kind, records },
        setProgress,
      );
      setProgress(null);
      downloadBlob(new Blob([res.buffer], { type: res.mime }), res.filename);
      pushToast(`已导出 ${res.filename}`, 'ok');
    } catch (err) {
      setProgress(null);
      pushToast(err instanceof Error ? err.message : '导出失败', 'err');
    }
  };

  const sumTotal = records.reduce((acc, r) => {
    const val = Number((r.fields['价税合计'] ?? '0').replace(/,/g, ''));
    return acc + (Number.isFinite(val) ? val : 0);
  }, 0);

  return (
    <>
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">批量上传电子发票 PDF（1:1 移植 28 字段规则引擎）</h2>
            <div className="card-sub">
              自动跳过无文字层的纯扫描件 PDF（不中断整批任务）；点击结果可查看全部 28 项字段明细
            </div>
          </div>
          <div className="btn-group btn-group-mobile-full">
            {records.length + skipped.length > 0 && (
              <button
                className="btn btn-sm btn-danger"
                onClick={() => {
                  setRecords([]);
                  setSkipped([]);
                }}
              >
                <Trash2 size={13} />
                清空列表
              </button>
            )}
            <button
              className="btn btn-sm"
              onClick={() => handleExport('exportMerged')}
              disabled={records.length === 0}
            >
              <Download size={13} />
              导出合并 Excel
            </button>
            <button
              className="btn btn-sm btn-success"
              onClick={() => handleExport('exportZip')}
              disabled={records.length === 0}
            >
              <FileArchive size={13} />
              导出完整 ZIP（明细+汇总）
            </button>
          </div>
        </div>

        <Dropzone
          accept=".pdf,application/pdf"
          multiple
          title="点击选择或拖拽多个电子发票 .pdf 文件"
          subtitle="纯浏览器本地解析（支持手机端直接上传微信/文件管理器中的 PDF 发票）"
          onFiles={handleFiles}
        />
      </div>

      <ProgressBanner progress={progress} />

      {records.length + skipped.length > 0 && (
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">已上传 PDF 总数</div>
            <div className="kpi-value mono">{records.length + skipped.length}</div>
            <div className="kpi-note">全部在浏览器本地读取</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">解析成功</div>
            <div className="kpi-value mono" style={{ color: 'var(--ok-text)' }}>
              {records.length}
            </div>
            <div className="kpi-note">支持 28 项发票字段</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">跳过（无文字层/异常）</div>
            <div className="kpi-value mono" style={{ color: 'var(--warn-text)' }}>
              {skipped.length}
            </div>
            <div className="kpi-note">不中断整批解析</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">成功发票价税合计</div>
            <div className="kpi-value mono">
              ¥ {sumTotal.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div className="kpi-note">7 项汇总字段自动对齐</div>
          </div>
        </div>
      )}

      {skipped.map((item, idx) => (
        <div key={idx} className="alert alert-warn">
          <div>
            <strong>已跳过 {item.pdfName}：</strong>
            <span>{item.reason}</span>
          </div>
        </div>
      ))}

      {records.length > 0 && (
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">汇总结果预览（点击任意行查看 28 项字段明细）</h2>
            </div>
          </div>

          {/* Desktop Table */}
          <div className="table-wrap desktop-only-table">
            <table>
              <thead>
                <tr>
                  <th>来源文件</th>
                  <th>发票号码</th>
                  <th>开票日期</th>
                  <th>购买方名称</th>
                  <th>销售方名称</th>
                  <th style={{ textAlign: 'right' }}>金额</th>
                  <th style={{ textAlign: 'right' }}>税额</th>
                  <th style={{ textAlign: 'right' }}>价税合计</th>
                </tr>
              </thead>
              <tbody>
                {records.map((rec, i) => (
                  <tr key={i} className="clickable" onClick={() => setActiveRecord(rec)}>
                    <td>
                      <strong>{rec.pdfName}</strong>
                    </td>
                    <td className="mono">{rec.fields['发票号码'] || ''}</td>
                    <td className="mono">{rec.fields['开票日期'] || ''}</td>
                    <td>{rec.fields['购买方名称'] || ''}</td>
                    <td>{rec.fields['销售方名称'] || ''}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>
                      {rec.fields['金额'] || ''}
                    </td>
                    <td className="mono" style={{ textAlign: 'right' }}>
                      {rec.fields['税额'] || ''}
                    </td>
                    <td className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                      {rec.fields['价税合计'] || ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="mobile-cards">
            {records.map((rec, i) => (
              <div
                key={i}
                className="mobile-card-item clickable"
                onClick={() => setActiveRecord(rec)}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ wordBreak: 'break-all' }}>{rec.pdfName}</strong>
                  <span className="badge badge-ok mono">
                    ¥ {rec.fields['价税合计'] || '0.00'}
                  </span>
                </div>
                <div className="mobile-kv">
                  <span className="mobile-kv-label">发票号码</span>
                  <span className="mono">{rec.fields['发票号码'] || '—'}</span>
                </div>
                <div className="mobile-kv">
                  <span className="mobile-kv-label">销售方</span>
                  <span>{rec.fields['销售方名称'] || '—'}</span>
                </div>
                <div className="mobile-kv">
                  <span className="mobile-kv-label">购买方</span>
                  <span>{rec.fields['购买方名称'] || '—'}</span>
                </div>
                <div className="card-sub" style={{ color: 'var(--primary)' }}>
                  点击查看全部 28 项字段明细 →
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <SlideDrawer
        open={Boolean(activeRecord)}
        title={activeRecord?.pdfName ?? ''}
        subtitle={activeRecord ? `发票号码：${activeRecord.fields['发票号码'] || '未提取'}` : undefined}
        onClose={() => setActiveRecord(null)}
      >
        {activeRecord && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: '40%' }}>字段名</th>
                  <th>提取值</th>
                </tr>
              </thead>
              <tbody>
                {FIELD_ORDER.map((field) => {
                  const val = activeRecord.fields[field] ?? '';
                  return (
                    <tr key={field}>
                      <td>
                        <strong>{field}</strong>
                      </td>
                      <td className="mono" style={{ wordBreak: 'break-all' }}>
                        {val ? (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <span>{val}</span>
                            <button
                              className="btn btn-sm"
                              style={{ padding: '2px 6px', minHeight: 24 }}
                              onClick={() => {
                                if (navigator.clipboard) navigator.clipboard.writeText(val).catch(() => {});
                                pushToast(`已复制 ${field}`, 'ok');
                              }}
                              title="复制"
                            >
                              <Copy size={12} />
                            </button>
                          </span>
                        ) : (
                          <span style={{ color: '#94A3B8' }}>（空）</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SlideDrawer>
    </>
  );
}
