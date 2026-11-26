import JSZip from 'jszip';
import {
  readWorkbookSheets,
  sha256Hex,
  writeStyledWorkbook,
  type ParsedWorkbook,
} from '../../platform/excel/excelIo';
import type { TaskProgressEvent } from '../../platform/execution/types';
import type { LogisticsConfig, TableRoleName } from './schema';
import {
  detectShop,
  gridToRecords,
  inspectTotalCandidates,
  matchTableName,
  scanTablesIntoConfig,
  type DetectedFileInfo,
  type TotalSheetCandidate,
} from './core/scanner';
import {
  buildTwoInOneSheetSpecs,
  runTwoInOneForShop,
  type ShopTwoInOneResult,
} from './core/twoInOneEngine';
import {
  buildFixedBaseSheetSpecs,
  runFixedBaseAppend,
  runFixedBaseInitial,
  type FixedBaseResult,
} from './core/fixedBaseAppendEngine';

export interface LogisticsWorkerFile {
  id: string;
  name: string;
  buffer: ArrayBuffer;
  roleOverride?: TableRoleName;
  shopOverride?: string;
}

export type LogisticsWorkerRequest =
  | {
      kind: 'scan';
      files: LogisticsWorkerFile[];
      config: LogisticsConfig;
    }
  | {
      kind: 'runMode1';
      files: LogisticsWorkerFile[];
      config: LogisticsConfig;
      selectedShops: string[];
    }
  | {
      kind: 'inspectTotal';
      buffer: ArrayBuffer;
    }
  | {
      kind: 'runMode2';
      subMode: 'initial' | 'append';
      baseBuffer: ArrayBuffer;
      dailyBuffer: ArrayBuffer;
      dailyFileName: string;
      totalSheetOverride?: string;
      strict28Columns: boolean;
    };

export type LogisticsWorkerResponse =
  | {
      kind: 'scanResult';
      updatedConfig: LogisticsConfig;
      detectedFiles: DetectedFileInfo[];
      shopNames: string[];
    }
  | {
      kind: 'mode1Result';
      shopResults: ShopTwoInOneResult[];
      downloadBuffer: ArrayBuffer;
      downloadFilename: string;
      isZip: boolean;
    }
  | {
      kind: 'inspectTotalResult';
      candidates: TotalSheetCandidate[];
    }
  | {
      kind: 'mode2Result';
      result: FixedBaseResult;
      baseSha256: string;
      dailySha256: string;
      downloadBuffer: ArrayBuffer;
      downloadFilename: string;
    };

const workerScope = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((e: MessageEvent<{ requestId: string; payload: LogisticsWorkerRequest }>) => void) | null;
};

function postProgress(requestId: string, event: TaskProgressEvent) {
  workerScope.postMessage({ type: 'progress', requestId, event });
}

workerScope.onmessage = async (
  e: MessageEvent<{ requestId: string; payload: LogisticsWorkerRequest }>,
) => {
  const { requestId, payload } = e.data;
  try {
    if (payload.kind === 'scan') {
      postProgress(requestId, {
        phase: 'reading',
        percent: 25,
        message: '正在浏览器内存中解析表格表头...',
      });
      const parsed = payload.files.map((f) => ({
        id: f.id,
        name: f.name,
        workbook: readWorkbookSheets(f.buffer),
        roleOverride: f.roleOverride,
        shopOverride: f.shopOverride,
      }));
      postProgress(requestId, {
        phase: 'processing',
        percent: 75,
        message: '正在统计列非空率与样本值...',
      });
      const res = scanTablesIntoConfig(parsed, payload.config);
      workerScope.postMessage({
        type: 'result',
        requestId,
        data: { kind: 'scanResult', ...res } satisfies LogisticsWorkerResponse,
      });
      return;
    }

    if (payload.kind === 'runMode1') {
      postProgress(requestId, {
        phase: 'reading',
        percent: 15,
        message: '正在按店铺分组读取工作簿...',
      });
      const grouped = new Map<
        string,
        Record<TableRoleName, { rows: Record<string, string>[]; cols: string[] }>
      >();

      for (const f of payload.files) {
        if (f.name.startsWith('~$')) continue;
        const wb = readWorkbookSheets(f.buffer);
        const sheetName = wb.sheetNames[0];
        const grid = sheetName ? wb.sheets[sheetName] ?? [] : [];
        const { headers, rows } = gridToRecords(grid, f.name);
        const role = f.roleOverride ?? matchTableName(f.name, payload.config.tables);
        if (!role) continue;
        const shop = f.shopOverride?.trim() || detectShop(f.name, payload.config.shop_aliases);
        if (payload.selectedShops.length > 0 && !payload.selectedShops.includes(shop)) {
          continue;
        }
        let shopEntry = grouped.get(shop);
        if (!shopEntry) {
          shopEntry = {
            包裹中心导出: { rows: [], cols: [] },
            售后单: { rows: [], cols: [] },
            退回表: { rows: [], cols: [] },
          };
          grouped.set(shop, shopEntry);
        }
        const bucket = shopEntry[role];
        for (const h of headers) {
          if (!bucket.cols.includes(h)) bucket.cols.push(h);
        }
        bucket.rows.push(...rows);
      }

      if (grouped.size === 0) {
        throw new Error('没有匹配到可执行的店铺表格，请检查文件归属或店铺筛选');
      }

      const shopResults: ShopTwoInOneResult[] = [];
      const shopBuffers: Array<{ name: string; buffer: ArrayBuffer }> = [];
      const entries = Array.from(grouped.entries());

      for (let i = 0; i < entries.length; i++) {
        const [shop, tables] = entries[i];
        postProgress(requestId, {
          phase: 'processing',
          percent: 25 + Math.round(((i + 0.5) / entries.length) * 50),
          message: `正在执行【${shop}】2合1 合并与退回比对...`,
        });
        const res = runTwoInOneForShop(
          shop,
          tables.包裹中心导出.rows,
          tables.包裹中心导出.cols,
          tables.售后单.rows,
          tables.售后单.cols,
          tables.退回表.rows,
          tables.退回表.cols,
          payload.config,
        );
        shopResults.push(res);
        const specs = buildTwoInOneSheetSpecs(res, payload.config.merge.output_sheets);
        const buf = await writeStyledWorkbook(specs);
        shopBuffers.push({ name: `物流2合1及退回比对_${shop}.xlsx`, buffer: buf });
      }

      postProgress(requestId, {
        phase: 'exporting',
        percent: 90,
        message: '正在生成导出文件...',
      });

      let downloadBuffer: ArrayBuffer;
      let downloadFilename: string;
      let isZip = false;

      if (shopBuffers.length === 1) {
        downloadBuffer = shopBuffers[0].buffer;
        downloadFilename = shopBuffers[0].name;
      } else {
        const zip = new JSZip();
        for (const item of shopBuffers) {
          zip.file(item.name, item.buffer);
        }
        const u8 = await zip.generateAsync({ type: 'uint8array' });
        downloadBuffer = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
        downloadFilename = '物流2合1及退回比对_全部店铺.zip';
        isZip = true;
      }

      workerScope.postMessage(
        {
          type: 'result',
          requestId,
          data: {
            kind: 'mode1Result',
            shopResults,
            downloadBuffer,
            downloadFilename,
            isZip,
          } satisfies LogisticsWorkerResponse,
        },
        [downloadBuffer],
      );
      return;
    }

    if (payload.kind === 'inspectTotal') {
      const wb: ParsedWorkbook = readWorkbookSheets(payload.buffer);
      const candidates = inspectTotalCandidates(wb);
      workerScope.postMessage({
        type: 'result',
        requestId,
        data: { kind: 'inspectTotalResult', candidates } satisfies LogisticsWorkerResponse,
      });
      return;
    }

    if (payload.kind === 'runMode2') {
      postProgress(requestId, {
        phase: 'reading',
        percent: 20,
        message: '正在读取固定底表与单日面单表...',
      });
      const [baseSha256, dailySha256] = await Promise.all([
        sha256Hex(payload.baseBuffer),
        sha256Hex(payload.dailyBuffer),
      ]);
      const baseWb = readWorkbookSheets(payload.baseBuffer);
      const dailyWb = readWorkbookSheets(payload.dailyBuffer);

      postProgress(requestId, {
        phase: 'processing',
        percent: 60,
        message:
          payload.subMode === 'initial'
            ? '正在按运单号首次精确回填...'
            : '正在增量续填空白单日区域并隔离冲突...',
      });

      const result =
        payload.subMode === 'initial'
          ? runFixedBaseInitial(baseWb, dailyWb, payload.dailyFileName, {
              totalSheetOverride: payload.totalSheetOverride,
              strict28Columns: payload.strict28Columns,
            })
          : runFixedBaseAppend(baseWb, dailyWb, payload.dailyFileName, {
              strict28Columns: payload.strict28Columns,
            });

      postProgress(requestId, {
        phase: 'exporting',
        percent: 88,
        message: '正在写入 4-Sheet 样式 Excel...',
      });
      const specs = buildFixedBaseSheetSpecs(result);
      const downloadBuffer = await writeStyledWorkbook(specs);
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const downloadFilename =
        payload.subMode === 'initial'
          ? `运单号完整合并结果_${stamp}.xlsx`
          : `运单号完整合并结果_累计补充_${stamp}.xlsx`;

      workerScope.postMessage(
        {
          type: 'result',
          requestId,
          data: {
            kind: 'mode2Result',
            result,
            baseSha256,
            dailySha256,
            downloadBuffer,
            downloadFilename,
          } satisfies LogisticsWorkerResponse,
        },
        [downloadBuffer],
      );
    }
  } catch (err) {
    workerScope.postMessage({
      type: 'error',
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
