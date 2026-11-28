import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Merge, Play, ShieldCheck, Trash2, X } from 'lucide-react';
import { writeStyledWorkbook } from '../../../platform/excel/excelIo';
import { runInWorker } from '../../../platform/execution/workerRunner';
import type { TaskProgressEvent } from '../../../platform/execution/types';
import { useToolHandoff } from '../../../platform/handoff/ToolHandoffContext';
import { loadVersionedConfig, saveVersionedConfig } from '../../../platform/storage/versionedStorage';
import { Dropzone } from '../../../platform/ui/Dropzone';
import { Modal } from '../../../platform/ui/Modal';
import { ProgressBanner } from '../../../platform/ui/ProgressBanner';
import { useToast } from '../../../platform/ui/ToastContext';
import {
  detectSimilarGroups,
  type DetectedFileInfo,
} from '../core/scanner';
import type { ShopTwoInOneResult } from '../core/twoInOneEngine';
import {
  createDefaultLogisticsConfig,
  exportCompatibleMergeJson,
  migrateLogisticsConfig,
  sanitizeConfigForStorage,
  TABLE_A,
  TABLE_B,
  TABLE_C,
  type GroupMode,
  type JoinType,
  type LogisticsConfig,
  type TableRoleName,
} from '../schema';
import type { LogisticsWorkerResponse } from '../worker';
import { ColumnConfigurator } from './ColumnConfigurator';
import { Mode1CompareView } from './Mode1CompareView';
import { Mode1MergePreview } from './Mode1MergePreview';
import { Mode2Panel } from './Mode2Panel';

const STORAGE_KEY = 'ops_toolbox_logistics_config_v2';

function createLogisticsWorker() {
  return new Worker(new URL('../worker.ts', import.meta.url), { type: 'module' });
}

interface LocalFileEntry {
  id: string;
  file: File;
  roleOverride?: TableRoleName;
  shopOverride?: string;
}

export default function LogisticsPage() {
  const { pushToast } = useToast();
  const { pendingHandoff, clearHandoff } = useToolHandoff();
  const jsonInputRef = useRef<HTMLInputElement>(null);
  const consumedHandoffRef = useRef<number | null>(null);

  const [mode, setMode] = useState<'mode1' | 'mode2'>('mode1');
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [config, setConfig] = useState<LogisticsConfig>(() =>
    loadVersionedConfig(STORAGE_KEY, migrateLogisticsConfig, createDefaultLogisticsConfig),
  );
  const [localFiles, setLocalFiles] = useState<LocalFileEntry[]>([]);
  const [detected, setDetected] = useState<DetectedFileInfo[]>([]);
  const [shopNames, setShopNames] = useState<string[]>([]);
  const [selectedShop, setSelectedShop] = useState<string>('全部分组');
  const [progress, setProgress] = useState<TaskProgressEvent | null>(null);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);

  const [mergeOutput, setMergeOutput] = useState<{
    shopResults: ShopTwoInOneResult[];
    downloadBuffer: ArrayBuffer;
    downloadFilename: string;
    isZip: boolean;
  } | null>(null);

  const [compareOutput, setCompareOutput] = useState<{
    shopResults: ShopTwoInOneResult[];
    downloadBuffer: ArrayBuffer;
    downloadFilename: string;
    isZip: boolean;
  } | null>(null);

  const updateAndPersistConfig = (next: LogisticsConfig) => {
    setConfig(next);
    // Strip all data samples & shop names before saving rules to browser storage
    saveVersionedConfig(STORAGE_KEY, 2, sanitizeConfigForStorage(next));
  };

  const scanFiles = async (entries: LocalFileEntry[], cfg: LogisticsConfig) => {
    if (entries.length === 0) {
      setDetected([]);
      setShopNames([]);
      const resetCols = structuredClone(cfg);
      resetCols.tables[TABLE_A].columns = [];
      resetCols.tables[TABLE_B].columns = [];
      resetCols.tables[TABLE_C].columns = [];
      updateAndPersistConfig(resetCols);
      return;
    }
    try {
      const workerFiles = await Promise.all(
        entries.map(async (e) => ({
          id: e.id,
          name: e.file.name,
          buffer: await e.file.arrayBuffer(),
          roleOverride: e.roleOverride,
          shopOverride: e.shopOverride,
        })),
      );
      const transfers = workerFiles.map((f) => f.buffer);
      const res = await runInWorker<unknown, LogisticsWorkerResponse>(
        createLogisticsWorker,
        { kind: 'scan', files: workerFiles, config: cfg },
        setProgress,
        transfers,
      );
      if (res.kind === 'scanResult') {
        updateAndPersistConfig(res.updatedConfig);
        setDetected(res.detectedFiles);
        setShopNames(res.shopNames);
        setProgress(null);
      }
    } catch (err) {
      setProgress(null);
      pushToast(err instanceof Error ? err.message : '表头扫描失败', 'err');
    }
  };

  const handleAddFiles = async (files: File[], forcedRole?: TableRoleName) => {
    const valid = files.filter((f) => !f.name.startsWith('~$') && /\.(xlsx|xls)$/i.test(f.name));
    if (valid.length === 0) {
      pushToast('请选择有效的 .xlsx / .xls 表格文件', 'err');
      return;
    }
    const nextEntries = [
      ...localFiles,
      ...valid.map((file, i) => ({
        id: `${Date.now()}_${i}_${file.name}`,
        file,
        roleOverride: forcedRole,
      })),
    ];
    setLocalFiles(nextEntries);
    await scanFiles(nextEntries, config);
    pushToast(`已加载 ${valid.length} 个表格文件（仅在本地内存处理）`, 'ok');
  };

  // Consume in-memory tracking number handoff from Waybill OCR tool (zero cross-plugin import)
  useEffect(() => {
    if (!pendingHandoff || pendingHandoff.kind !== 'tracking-number-list') return;
    if (consumedHandoffRef.current === pendingHandoff.createdAt) return;
    consumedHandoffRef.current = pendingHandoff.createdAt;

    const payload = pendingHandoff;
    clearHandoff(payload.createdAt);

    void (async () => {
      try {
        const rows = payload.items.map((item, idx) => [
          String(idx + 1),
          item.trackingNumber,
          item.source,
          item.statusLabel,
          item.fileName,
        ]);
        const buffer = await writeStyledWorkbook([
          {
            name: '面单识别单号表',
            headers: ['序号', '物流单号', '识别方式', '状态', '图片文件名'],
            rows,
          },
        ]);
        const virtualFile = new File([buffer], `${payload.batchName}.xlsx`, {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        setMode('mode1');
        await handleAddFiles([virtualFile], TABLE_C);
        pushToast(
          `已从快递单号识别带入 ${payload.items.length} 条单号，自动设为「表 C（待核对单号表）」！`,
          'ok',
        );
      } catch (err) {
        pushToast(
          err instanceof Error ? err.message : '带入面单识别单号表失败',
          'err',
        );
      }
    })();
  }, [pendingHandoff, clearHandoff]);

  const handleRemoveOneFile = async (id: string) => {
    const nextEntries = localFiles.filter((item) => item.id !== id);
    setLocalFiles(nextEntries);
    setMergeOutput(null);
    setCompareOutput(null);
    await scanFiles(nextEntries, config);
    pushToast('已移除该文件', 'info');
  };

  const handleClearAll = () => {
    setLocalFiles([]);
    setDetected([]);
    setShopNames([]);
    setSelectedShop('全部分组');
    setMergeOutput(null);
    setCompareOutput(null);
    setStep(1);
    const fresh = createDefaultLogisticsConfig();
    setConfig(fresh);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // ignore
    }
    pushToast('已清空全部文件、结果与本机规则缓存', 'ok');
  };

  const handleMergeSimilarGroups = async (shortName: string, longName: string) => {
    const nextFiles = localFiles.map((entry) => {
      const det = detected.find((d) => d.id === entry.id);
      if (det && det.shop === shortName) {
        return { ...entry, shopOverride: longName };
      }
      return entry;
    });
    setLocalFiles(nextFiles);
    await scanFiles(nextFiles, config);
    pushToast(`已将「${shortName}」合并入「${longName}」`, 'ok');
  };

  const runWorkerTask = async (kind: 'runMergeOnly' | 'runFullCompare') => {
    if (localFiles.length === 0) {
      pushToast('请先上传需要合并的表格', 'err');
      return;
    }
    try {
      const workerFiles = await Promise.all(
        localFiles.map(async (e) => ({
          id: e.id,
          name: e.file.name,
          buffer: await e.file.arrayBuffer(),
          roleOverride: e.roleOverride,
          shopOverride: e.shopOverride,
        })),
      );
      const transfers = workerFiles.map((f) => f.buffer);
      const selectedShops =
        config.groupMode === 'single' || selectedShop === '全部分组' ? [] : [selectedShop];
      const res = await runInWorker<unknown, LogisticsWorkerResponse>(
        createLogisticsWorker,
        { kind, files: workerFiles, config, selectedShops },
        setProgress,
        transfers,
      );
      if (res.kind === 'mergeOnlyResult') {
        setMergeOutput(res);
        setProgress(null);
        setStep(3);
        pushToast('两张表已合并完成，可直接预览或下载 Excel！', 'ok');
      } else if (res.kind === 'fullCompareResult') {
        setCompareOutput(res);
        setProgress(null);
        setStep(4);
        pushToast('第 3 张表比对核查完成！', 'ok');
      }
    } catch (err) {
      setProgress(null);
      pushToast(err instanceof Error ? err.message : '计算失败', 'err');
    }
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const migrated = migrateLogisticsConfig(parsed);
      updateAndPersistConfig(migrated);
      pushToast('已成功导入配置模板', 'ok');
      if (localFiles.length > 0) {
        await scanFiles(localFiles, migrated);
      }
    } catch {
      pushToast('JSON 配置文件格式无效', 'err');
    } finally {
      e.target.value = '';
    }
  };

  const colOptionsA = useMemo(() => config.tables[TABLE_A].columns.map((c) => c.name), [config]);
  const colOptionsB = useMemo(() => config.tables[TABLE_B].columns.map((c) => c.name), [config]);
  const similarGroups = useMemo(() => detectSimilarGroups(shopNames), [shopNames]);
  const compareFileChips = useMemo(
    () =>
      detected
        .filter((d) => d.role === TABLE_C)
        .map((d) => ({ id: d.id, name: d.name, shop: d.shop, rowCount: d.rowCount })),
    [detected],
  );

  const labelA = config.tableLabels.A || '表 A（左侧主表）';
  const labelB = config.tableLabels.B || '表 B（右侧关联表）';

  return (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
          marginBottom: 14,
        }}
      >
        <div className="mode-switch" role="tablist">
          <button
            className={`mode-btn${mode === 'mode1' ? ' active' : ''}`}
            onClick={() => setMode('mode1')}
          >
            通用两表合并 & 第 3 表核对
          </button>
          <button
            className={`mode-btn${mode === 'mode2' ? ' active' : ''}`}
            onClick={() => setMode('mode2')}
          >
            固定底表逐日增量续填（月度账单）
          </button>
        </div>

        <span className="badge badge-ok">
          <ShieldCheck size={13} />
          数据仅留本机内存 · 绝不传 GitHub
        </span>
      </div>

      {mode === 'mode2' ? (
        <Mode2Panel />
      ) : (
        <>
          <div className="step-ribbon-4">
            <button className={`step-pill${step === 1 ? ' active' : ''}`} onClick={() => setStep(1)}>
              <span className="step-num">1</span>
              <div>
                <strong>上传表格与分组</strong>
                <div className="card-sub">传表 A 与表 B（任意表名）</div>
              </div>
            </button>
            <button className={`step-pill${step === 2 ? ' active' : ''}`} onClick={() => setStep(2)}>
              <span className="step-num">2</span>
              <div>
                <strong>选对齐列与保留列</strong>
                <div className="card-sub">设置按哪列对上、留哪些列</div>
              </div>
            </button>
            <button
              className={`step-pill${step === 3 ? ' active' : ''}`}
              onClick={() => {
                if (!mergeOutput) {
                  pushToast('请先在第 2 步点击“开始合并两张表”', 'info');
                  return;
                }
                setStep(3);
              }}
            >
              <span className="step-num">3</span>
              <div>
                <strong>预览与导出合并表</strong>
                <div className="card-sub">双色分隔，直接下载 Excel</div>
              </div>
            </button>
            <button className={`step-pill${step === 4 ? ' active' : ''}`} onClick={() => setStep(4)}>
              <span className="step-num">4</span>
              <div>
                <strong>第 3 表比对核查</strong>
                <div className="card-sub">可选 · 查漏售后与异常差异</div>
              </div>
            </button>
          </div>

          <ProgressBanner progress={progress} />

          {step === 1 && (
            <>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">第 1 步：上传要合并的两张 Excel 表格</h2>
                    <div className="card-sub">
                      可分别传表 A 和表 B（不限制文件名）；也可直接把多份表格一次性拖进下方“智能批量归类区”
                    </div>
                  </div>
                  <div className="btn-group btn-group-mobile-full">
                    {localFiles.length > 0 && (
                      <button className="btn btn-sm btn-danger" onClick={handleClearAll}>
                        <Trash2 size={13} />
                        清空全部文件与缓存
                      </button>
                    )}
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => setStep(2)}
                      disabled={localFiles.length === 0}
                    >
                      去第 2 步选对齐列 ➔
                    </button>
                  </div>
                </div>

                <div className="form-grid" style={{ marginBottom: 14 }}>
                  <div>
                    <label className="field-label">表 A 显示名称（如：包裹导出 / 订单表）</label>
                    <input
                      className="input"
                      style={{ marginBottom: 8 }}
                      value={config.tableLabels.A}
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.tableLabels.A = e.target.value;
                        updateAndPersistConfig(next);
                      }}
                    />
                    <Dropzone
                      accept=".xlsx,.xls"
                      multiple
                      title={`上传 ${labelA}`}
                      subtitle="不限制文件名，传入即归为表 A"
                      onFiles={(fs) => handleAddFiles(fs, TABLE_A)}
                    />
                  </div>

                  <div>
                    <label className="field-label">表 B 显示名称（如：售后单 / 结算明细）</label>
                    <input
                      className="input"
                      style={{ marginBottom: 8 }}
                      value={config.tableLabels.B}
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.tableLabels.B = e.target.value;
                        updateAndPersistConfig(next);
                      }}
                    />
                    <Dropzone
                      accept=".xlsx,.xls"
                      multiple
                      title={`上传 ${labelB}`}
                      subtitle="不限制文件名，传入即归为表 B"
                      onFiles={(fs) => handleAddFiles(fs, TABLE_B)}
                    />
                  </div>
                </div>

                <Dropzone
                  accept=".xlsx,.xls"
                  multiple
                  title="或：一次性批量拖入多张表格（自动按文件名关键词识别 A / B / C 表与分组）"
                  subtitle="文件仅在当前浏览器内存解析，不会上传 GitHub 或保存真实数据样本"
                  onFiles={(fs) => handleAddFiles(fs)}
                />
              </div>

              {detected.length > 0 && (
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">已加载文件列表（共 {detected.length} 个）</h2>
                      <div className="card-sub">
                        如果只有 1 套表直接合并，选「直接合并成一份」；如果有多家店铺分开出表，选「按分组分别生成」
                      </div>
                    </div>
                    <select
                      className="select"
                      style={{ maxWidth: 260 }}
                      value={config.groupMode}
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.groupMode = e.target.value as GroupMode;
                        updateAndPersistConfig(next);
                      }}
                    >
                      <option value="by_group">按文件分组/店铺分别出表 ({shopNames.length} 组)</option>
                      <option value="single">全部直接合并成同一份总表（不分分组）</option>
                    </select>
                  </div>

                  {config.groupMode === 'by_group' && similarGroups.length > 0 && (
                    <div className="alert alert-warn" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                      <span>
                        检测到名称相近的分组（可能是文件名缩写不同造成的拆分），是否合并为同一组？
                      </span>
                      <div className="btn-group">
                        {similarGroups.map((sg) => (
                          <button
                            key={`${sg.shortName}_${sg.longName}`}
                            className="btn btn-sm btn-primary"
                            onClick={() => handleMergeSimilarGroups(sg.shortName, sg.longName)}
                          >
                            <Merge size={13} />
                            把「{sg.shortName}」并入「{sg.longName}」
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="file-grid">
                    {detected.map((df) => {
                      const entryIdx = localFiles.findIndex((e) => e.id === df.id);
                      return (
                        <div key={df.id} className="file-chip">
                          <div className="file-chip-top">
                            <span className="file-name" title={df.name}>
                              {df.name}
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className="badge badge-neutral mono">{df.rowCount} 行</span>
                              <button
                                className="btn btn-sm btn-danger"
                                style={{ minHeight: 26, padding: '2px 7px' }}
                                onClick={() => handleRemoveOneFile(df.id)}
                                title="移除此文件"
                              >
                                <X size={13} />
                              </button>
                            </div>
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 6 }}>
                            <select
                              className="select select-sm"
                              value={df.role ?? ''}
                              onChange={async (e) => {
                                const role = (e.target.value || undefined) as TableRoleName | undefined;
                                const next = localFiles.map((item, i) =>
                                  i === entryIdx ? { ...item, roleOverride: role } : item,
                                );
                                setLocalFiles(next);
                                await scanFiles(next, config);
                              }}
                            >
                              <option value="">未识别（请指定）</option>
                              <option value={TABLE_A}>{labelA}</option>
                              <option value={TABLE_B}>{labelB}</option>
                              <option value={TABLE_C}>{config.tableLabels.C}</option>
                            </select>
                            <input
                              className="input input-sm"
                              value={df.shop}
                              disabled={config.groupMode === 'single'}
                              onChange={(e) => {
                                const val = e.target.value;
                                const next = localFiles.map((item, i) =>
                                  i === entryIdx ? { ...item, shopOverride: val } : item,
                                );
                                setLocalFiles(next);
                              }}
                              onBlur={() => scanFiles(localFiles, config)}
                              aria-label="分组名称"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">第 2 步：设置两张表按哪一列对齐、保留哪些数据</h2>
                    <div className="card-sub">
                      19 位长订单号/运单号已全程保护，不会变成科学计数法；空白单号不会互相误匹配
                    </div>
                  </div>
                  <div className="btn-group btn-group-mobile-full">
                    <button className="btn btn-sm" onClick={() => setStep(1)}>
                      返回上一步
                    </button>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => runWorkerTask('runMergeOnly')}
                      disabled={localFiles.length === 0}
                    >
                      <Play size={13} />
                      开始合并两张表 ➔
                    </button>
                  </div>
                </div>

                <div className="form-grid">
                  {config.groupMode === 'by_group' && (
                    <div>
                      <label className="field-label">本次处理哪个分组</label>
                      <select
                        className="select"
                        value={selectedShop}
                        onChange={(e) => setSelectedShop(e.target.value)}
                      >
                        <option value="全部分组">全部分组一起处理 ({shopNames.length} 组)</option>
                        {shopNames.map((s) => (
                          <option key={s} value={s}>
                            仅处理：{s}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="field-label">合并范围（对不上号的行留不留）</label>
                    <select
                      className="select"
                      value={config.merge.join_type}
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.merge.join_type = e.target.value as JoinType;
                        updateAndPersistConfig(next);
                      }}
                    >
                      <option value="outer">保留两张表全部数据（推荐，对不上的也会标出）</option>
                      <option value="left">以 {labelA} 为准（只保留表 A 的单号）</option>
                      <option value="right">以 {labelB} 为准（只保留表 B 的单号）</option>
                      <option value="inner">只留两张表都对上的单号（取交集）</option>
                    </select>
                  </div>

                  <div>
                    <label className="field-label">{labelA} 用哪一列对齐</label>
                    <select
                      className="select"
                      value={
                        Array.isArray(config.merge.left_key)
                          ? config.merge.left_key[0]
                          : config.merge.left_key
                      }
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.merge.left_key = e.target.value;
                        updateAndPersistConfig(next);
                      }}
                    >
                      {(colOptionsA.length > 0 ? colOptionsA : ['订单编号', '运单号']).map((col) => (
                        <option key={col} value={col}>
                          {col}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="field-label">{labelB} 用哪一列对齐</label>
                    <select
                      className="select"
                      value={
                        Array.isArray(config.merge.right_key)
                          ? config.merge.right_key[0]
                          : config.merge.right_key
                      }
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.merge.right_key = e.target.value;
                        updateAndPersistConfig(next);
                      }}
                    >
                      {(colOptionsB.length > 0
                        ? colOptionsB
                        : ['订单号', '发货物流单号', '退货物流单号']
                      ).map((col) => (
                        <option key={col} value={col}>
                          {col}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <ColumnConfigurator
                config={config}
                showTableC={compareFileChips.length > 0}
                onChange={updateAndPersistConfig}
                onOpenJson={() => setJsonModalOpen(true)}
              />
            </>
          )}

          {step === 3 && mergeOutput && (
            <Mode1MergePreview
              {...mergeOutput}
              tableLabels={config.tableLabels}
              onBackToConfig={() => setStep(2)}
              onGoToCompare={() => setStep(4)}
            />
          )}

          {step === 4 && (
            <Mode1CompareView
              config={config}
              compareFiles={compareFileChips}
              onAddCompareFiles={(fs) => handleAddFiles(fs, TABLE_C)}
              onRemoveFile={handleRemoveOneFile}
              onChangeConfig={updateAndPersistConfig}
              onRunCompare={() => runWorkerTask('runFullCompare')}
              compareResult={compareOutput}
              onBackToMerge={() => setStep(mergeOutput ? 3 : 2)}
            />
          )}
        </>
      )}

      <Modal open={jsonModalOpen} title="导出 / 导入筛选规则模板" onClose={() => setJsonModalOpen(false)}>
        <div className="alert alert-info">
          <span>
            此处只保存“勾选了哪些列、按哪列对齐”等规则框架，<strong>已自动清除所有真实样例数据、填写率与店铺名称</strong>，可放心分享模板。
          </span>
        </div>
        <pre className="code-pre">{exportCompatibleMergeJson(config)}</pre>
        <input
          ref={jsonInputRef}
          type="file"
          accept=".json"
          style={{ display: 'none' }}
          onChange={handleImportJson}
        />
        <div className="btn-group" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
          <button
            className="btn btn-sm"
            onClick={() => {
              const fresh = createDefaultLogisticsConfig();
              updateAndPersistConfig(fresh);
              pushToast('已恢复默认规则配置', 'info');
            }}
          >
            恢复默认配置
          </button>
          <button className="btn btn-sm" onClick={() => jsonInputRef.current?.click()}>
            导入旧版 JSON 模板
          </button>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              const txt = exportCompatibleMergeJson(config);
              if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
              pushToast('已复制脱敏配置模板', 'ok');
            }}
          >
            复制模板 JSON
          </button>
        </div>
      </Modal>
    </>
  );
}
