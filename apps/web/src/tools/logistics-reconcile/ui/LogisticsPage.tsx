import React, { useMemo, useRef, useState } from 'react';
import { Play, Trash2 } from 'lucide-react';
import { runInWorker } from '../../../platform/execution/workerRunner';
import type { TaskProgressEvent } from '../../../platform/execution/types';
import { loadVersionedConfig, saveVersionedConfig } from '../../../platform/storage/versionedStorage';
import { Dropzone } from '../../../platform/ui/Dropzone';
import { Modal } from '../../../platform/ui/Modal';
import { ProgressBanner } from '../../../platform/ui/ProgressBanner';
import { useToast } from '../../../platform/ui/ToastContext';
import type { DetectedFileInfo } from '../core/scanner';
import type { ShopTwoInOneResult } from '../core/twoInOneEngine';
import {
  createDefaultLogisticsConfig,
  exportCompatibleMergeJson,
  migrateLogisticsConfig,
  TABLE_A,
  TABLE_B,
  TABLE_C,
  type JoinType,
  type LogisticsConfig,
  type TableRoleName,
} from '../schema';
import type { LogisticsWorkerResponse } from '../worker';
import { ColumnConfigurator } from './ColumnConfigurator';
import { Mode1ResultsView } from './Mode1ResultsView';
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
  const jsonInputRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<'mode1' | 'mode2'>('mode1');
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [config, setConfig] = useState<LogisticsConfig>(() =>
    loadVersionedConfig(STORAGE_KEY, migrateLogisticsConfig, createDefaultLogisticsConfig),
  );
  const [localFiles, setLocalFiles] = useState<LocalFileEntry[]>([]);
  const [detected, setDetected] = useState<DetectedFileInfo[]>([]);
  const [shopNames, setShopNames] = useState<string[]>([]);
  const [selectedShop, setSelectedShop] = useState<string>('全部店铺');
  const [progress, setProgress] = useState<TaskProgressEvent | null>(null);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);

  const [mode1Output, setMode1Output] = useState<{
    shopResults: ShopTwoInOneResult[];
    downloadBuffer: ArrayBuffer;
    downloadFilename: string;
    isZip: boolean;
  } | null>(null);

  const updateAndPersistConfig = (next: LogisticsConfig) => {
    setConfig(next);
    saveVersionedConfig(STORAGE_KEY, 2, next);
  };

  const scanFiles = async (entries: LocalFileEntry[], cfg: LogisticsConfig) => {
    if (entries.length === 0) return;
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
        pushToast(`扫描完成：识别 ${res.detectedFiles.length} 个文件，${res.shopNames.length} 个店铺`, 'ok');
      }
    } catch (err) {
      setProgress(null);
      pushToast(err instanceof Error ? err.message : '表头扫描失败', 'err');
    }
  };

  const handleAddFiles = async (files: File[]) => {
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
      })),
    ];
    setLocalFiles(nextEntries);
    await scanFiles(nextEntries, config);
  };

  const handleRunMode1 = async () => {
    if (localFiles.length === 0) {
      pushToast('请先在步骤 1 上传物流表格', 'err');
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
      const selectedShops = selectedShop === '全部店铺' ? [] : [selectedShop];
      const res = await runInWorker<unknown, LogisticsWorkerResponse>(
        createLogisticsWorker,
        { kind: 'runMode1', files: workerFiles, config, selectedShops },
        setProgress,
        transfers,
      );
      if (res.kind === 'mode1Result') {
        setMode1Output(res);
        setProgress(null);
        setStep(3);
        pushToast(`核对完成，已生成 ${res.shopResults.length} 个店铺结果`, 'ok');
      }
    } catch (err) {
      setProgress(null);
      pushToast(err instanceof Error ? err.message : '合并计算失败', 'err');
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
      pushToast('已成功导入兼容配置并升级为 v2 格式', 'ok');
      if (localFiles.length > 0) {
        await scanFiles(localFiles, migrated);
      }
    } catch {
      pushToast('JSON 配置文件格式无效', 'err');
    } finally {
      e.target.value = '';
    }
  };

  const keptA = config.tables[TABLE_A].columns.filter((c) => c.keep).length;
  const keptB = config.tables[TABLE_B].columns.filter((c) => c.keep).length;
  const keptC = config.tables[TABLE_C].columns.filter((c) => c.keep).length;

  const colOptionsA = useMemo(
    () => config.tables[TABLE_A].columns.map((c) => c.name),
    [config],
  );
  const colOptionsB = useMemo(
    () => config.tables[TABLE_B].columns.map((c) => c.name),
    [config],
  );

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
            模式一：三表 2合1 核对 (原 A1 升级)
          </button>
          <button
            className={`mode-btn${mode === 'mode2' ? ' active' : ''}`}
            onClick={() => setMode('mode2')}
          >
            模式二：固定底表逐日续填 (原 B4 融入)
          </button>
        </div>
        <span className="badge badge-info">19 位订单/运单号全文本保护</span>
      </div>

      {mode === 'mode2' ? (
        <Mode2Panel />
      ) : (
        <>
          <div className="step-ribbon">
            <button className={`step-pill${step === 1 ? ' active' : ''}`} onClick={() => setStep(1)}>
              <span className="step-num">1</span>
              <div>
                <strong>上传与表识别</strong>
                <div className="card-sub">自动识别店铺与表角色</div>
              </div>
            </button>
            <button className={`step-pill${step === 2 ? ' active' : ''}`} onClick={() => setStep(2)}>
              <span className="step-num">2</span>
              <div>
                <strong>规则与列配置</strong>
                <div className="card-sub">可视化勾选列/主键/聚合</div>
              </div>
            </button>
            <button
              className={`step-pill${step === 3 ? ' active' : ''}`}
              onClick={() => {
                if (!mode1Output) {
                  pushToast('请先运行一次核对生成结果', 'err');
                  return;
                }
                setStep(3);
              }}
            >
              <span className="step-num">3</span>
              <div>
                <strong>结果核对与导出</strong>
                <div className="card-sub">网页即时筛选与 Excel 导出</div>
              </div>
            </button>
          </div>

          <div className="pipeline-bar">
            <div className="pipe-nodes">
              <div className="pipe-node">
                <strong>A表：包裹中心导出</strong>
                <span>
                  留 {keptA}/{config.tables[TABLE_A].columns.length} 列 · 主键{' '}
                  {Array.isArray(config.merge.left_key)
                    ? config.merge.left_key.join('+')
                    : config.merge.left_key}
                </span>
              </div>
              <span className="pipe-op">{config.merge.join_type.toUpperCase()} JOIN</span>
              <div className="pipe-node">
                <strong>B表：售后单</strong>
                <span>
                  留 {keptB}/{config.tables[TABLE_B].columns.length} 列 · 主键{' '}
                  {Array.isArray(config.merge.right_key)
                    ? config.merge.right_key.join('+')
                    : config.merge.right_key}
                </span>
              </div>
              <span className="pipe-arrow">➔</span>
              <div className="pipe-node">
                <strong>C表：退回表比对</strong>
                <span>
                  留 {keptC}/{config.tables[TABLE_C].columns.length} 列 · 主键{' '}
                  {Array.isArray(config.merge.compare_key)
                    ? config.merge.compare_key.join('+')
                    : config.merge.compare_key}
                </span>
              </div>
            </div>
            <div className="btn-group btn-group-mobile-full">
              <button className="btn btn-sm" onClick={() => setJsonModalOpen(true)}>
                方案 / JSON
              </button>
              <button
                className="btn btn-sm btn-primary"
                onClick={handleRunMode1}
                disabled={localFiles.length === 0}
              >
                <Play size={13} />
                一键运行核对
              </button>
            </div>
          </div>

          <ProgressBanner progress={progress} />

          {step === 1 && (
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">步骤 1：上传物流 Excel 并核对店铺归属</h2>
                  <div className="card-sub">
                    支持一次选择多份包裹导出、售后单与退回表（自动识别关键词并跳过 ~$ 临时文件）
                  </div>
                </div>
                <div className="btn-group">
                  {localFiles.length > 0 && (
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => {
                        setLocalFiles([]);
                        setDetected([]);
                        setShopNames([]);
                        setMode1Output(null);
                      }}
                    >
                      <Trash2 size={13} />
                      清空文件
                    </button>
                  )}
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => setStep(2)}
                    disabled={localFiles.length === 0}
                  >
                    去配置列与主键 ➔
                  </button>
                </div>
              </div>

              <Dropzone
                accept=".xlsx,.xls"
                multiple
                title="点击选择或拖拽多个 .xlsx 表格文件"
                subtitle="支持手机端直接从文件/微信文档选择 · 所有解析均在本地浏览器完成"
                onFiles={handleAddFiles}
              />

              {detected.length > 0 && (
                <div className="file-grid">
                  {detected.map((df) => {
                    const entryIdx = localFiles.findIndex((e) => e.id === df.id);
                    return (
                      <div key={df.id} className="file-chip">
                        <div className="file-chip-top">
                          <span className="file-name" title={df.name}>
                            {df.name}
                          </span>
                          <span className="badge badge-neutral mono">{df.rowCount} 行</span>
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
                            <option value={TABLE_A}>{TABLE_A}</option>
                            <option value={TABLE_B}>{TABLE_B}</option>
                            <option value={TABLE_C}>{TABLE_C}</option>
                          </select>
                          <input
                            className="input input-sm"
                            value={df.shop}
                            onChange={(e) => {
                              const val = e.target.value;
                              const next = localFiles.map((item, i) =>
                                i === entryIdx ? { ...item, shopOverride: val } : item,
                              );
                              setLocalFiles(next);
                            }}
                            onBlur={() => scanFiles(localFiles, config)}
                            aria-label="店铺名称"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {step === 2 && (
            <>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">合并主键与连接方式</h2>
                    <div className="card-sub">
                      单列主键支持逗号合单拆行，空主键严格遵守 SQL NULL != NULL 不跨表误匹配
                    </div>
                  </div>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={handleRunMode1}
                    disabled={localFiles.length === 0}
                  >
                    <Play size={13} />
                    执行核对并查看结果
                  </button>
                </div>

                <div className="form-grid">
                  <div>
                    <label className="field-label">运行店铺范围</label>
                    <select
                      className="select"
                      value={selectedShop}
                      onChange={(e) => setSelectedShop(e.target.value)}
                    >
                      <option value="全部店铺">全部识别店铺 ({shopNames.length})</option>
                      {shopNames.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="field-label">JOIN 合并方式</label>
                    <select
                      className="select"
                      value={config.merge.join_type}
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.merge.join_type = e.target.value as JoinType;
                        updateAndPersistConfig(next);
                      }}
                    >
                      <option value="outer">OUTER（全外连接 · 保留两表全部）</option>
                      <option value="left">LEFT（以 A表包裹导出为主）</option>
                      <option value="right">RIGHT（以 B表售后单为主）</option>
                      <option value="inner">INNER（仅保留两表均命中）</option>
                    </select>
                  </div>
                  <div>
                    <label className="field-label">A表（包裹）合并主键</label>
                    <select
                      className="select"
                      value={Array.isArray(config.merge.left_key) ? config.merge.left_key[0] : config.merge.left_key}
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.merge.left_key = e.target.value;
                        next.merge.compare_key = e.target.value;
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
                    <label className="field-label">B表（售后单）合并主键</label>
                    <select
                      className="select"
                      value={Array.isArray(config.merge.right_key) ? config.merge.right_key[0] : config.merge.right_key}
                      onChange={(e) => {
                        const next = structuredClone(config);
                        next.merge.right_key = e.target.value;
                        updateAndPersistConfig(next);
                      }}
                    >
                      {(colOptionsB.length > 0 ? colOptionsB : ['订单号', '发货物流单号', '退货物流单号']).map((col) => (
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
                onChange={updateAndPersistConfig}
                onOpenJson={() => setJsonModalOpen(true)}
              />
            </>
          )}

          {step === 3 && mode1Output && (
            <Mode1ResultsView
              {...mode1Output}
              onBackToConfig={() => setStep(2)}
            />
          )}
        </>
      )}

      <Modal open={jsonModalOpen} title="配置方案管理 & merge_config.json 兼容" onClose={() => setJsonModalOpen(false)}>
        <div className="alert alert-info">
          <span>
            您的列勾选、别名与主键设置已自动保存在浏览器本地（schemaVersion 2）。您也可以导出或导入原有 Python 版 <code>merge_config.json</code>。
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
              updateAndPersistConfig(createDefaultLogisticsConfig());
              pushToast('已重置为默认脱敏配置', 'info');
            }}
          >
            恢复默认配置
          </button>
          <button className="btn btn-sm" onClick={() => jsonInputRef.current?.click()}>
            导入旧版 JSON
          </button>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              const txt = exportCompatibleMergeJson(config);
              if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
              pushToast('已复制 JSON 配置到剪贴板', 'ok');
            }}
          >
            复制 JSON
          </button>
        </div>
      </Modal>
    </>
  );
}
