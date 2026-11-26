import {
  cleanStr,
  keyOf,
  type CellValue,
  type ParsedWorkbook,
  type StyledSheetSpec,
} from '../../../platform/excel/excelIo';
import {
  findHeaderRow,
  inspectTotalCandidates,
  lastHeaderPosition,
} from './scanner';

export const WAYBILL_HEADER = '运单号';
export const MERGED_SHEET = '合并结果';
export const UNMATCHED_SHEET = '未匹配数据';
export const SUMMARY_SHEET = '汇总';
export const ISSUE_SHEET = '重复冲突';

export interface DailyRecord {
  sheet: string;
  row: number;
  key?: string;
  values: Record<string, string>;
}

export interface FixedBaseResult {
  subMode: 'initial' | 'append';
  mergedHeaders: string[];
  mergedRows: CellValue[][];
  totalColumnCount: number;
  dailyColumnCount: number;
  unmatchedHeaders: string[];
  unmatchedRows: CellValue[][];
  summaryRows: CellValue[][];
  issueRows: CellValue[][];
  report: {
    subMode: 'initial' | 'append';
    totalSheet?: string;
    metrics: {
      totalRows: number;
      totalColumns: number;
      dailyColumns: number;
      mergedColumns: number;
      matchedOrFilled: number;
      unmatched: number;
      conflicts: number;
      noWaybill: number;
    };
  };
}

function uniqueHeaders(raw: string[]): string[] {
  const used = new Set<string>();
  return raw.map((val, idx) => {
    const base = cleanStr(val) || `未命名列${idx + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}_${suffix++}`;
    }
    used.add(candidate);
    return candidate;
  });
}

export function readDailyIndex(
  wb: ParsedWorkbook,
  strict28Columns = false,
): {
  dailyHeaders: string[];
  dailyIndex: Map<string, DailyRecord[]>;
  recordsWithoutWaybill: DailyRecord[];
  stats: {
    sheets: Array<{ sheet: string; headerRow: number; columns: number; rowsWithWaybill: number }>;
    records: number;
    recordsWithoutWaybill: number;
    uniqueWaybills: number;
    duplicateWaybills: number;
  };
} {
  let canonicalHeaders: string[] | null = null;
  const records: DailyRecord[] = [];
  const recordsWithoutWaybill: DailyRecord[] = [];
  const sheetStats: Array<{
    sheet: string;
    headerRow: number;
    columns: number;
    rowsWithWaybill: number;
  }> = [];

  for (const sheetName of wb.sheetNames) {
    const grid = wb.sheets[sheetName] ?? [];
    const found = findHeaderRow(grid, [WAYBILL_HEADER]);
    if (!found) continue;

    const effectiveCount = lastHeaderPosition(found.headers);
    const localHeaders = uniqueHeaders(found.headers.slice(0, effectiveCount));
    if (strict28Columns && localHeaders.length !== 28) {
      throw new Error(
        `单日表工作表“${sheetName}”识别到 ${localHeaders.length} 列，不是严格模式要求的 28 列`,
      );
    }

    if (canonicalHeaders === null) {
      canonicalHeaders = localHeaders;
    } else if (
      localHeaders.length !== canonicalHeaders.length ||
      localHeaders.some((h, i) => h !== canonicalHeaders![i])
    ) {
      throw new Error(`单日表工作表“${sheetName}”的列名或顺序与前一个单日工作表不一致`);
    }

    const wbIdx = localHeaders.indexOf(WAYBILL_HEADER);
    let rowsWithKey = 0;

    for (let r = found.headerRow; r < grid.length; r++) {
      const rawRow = grid[r] ?? [];
      const rowValues = Array.from({ length: effectiveCount }, (_, c) => cleanStr(rawRow[c]));
      if (rowValues.every((v) => !v)) continue;

      const values: Record<string, string> = {};
      for (let c = 0; c < localHeaders.length; c++) {
        values[localHeaders[c]] = rowValues[c];
      }

      const key = keyOf(rowValues[wbIdx]);
      const rec: DailyRecord = {
        sheet: sheetName,
        row: r + 1,
        values,
      };
      if (!key) {
        recordsWithoutWaybill.push(rec);
      } else {
        rec.key = key;
        records.push(rec);
        rowsWithKey++;
      }
    }

    sheetStats.push({
      sheet: sheetName,
      headerRow: found.headerRow,
      columns: localHeaders.length,
      rowsWithWaybill: rowsWithKey,
    });
  }

  if (!canonicalHeaders) {
    throw new Error(`单日文件中没有找到包含“${WAYBILL_HEADER}”的工作表`);
  }

  const dailyIndex = new Map<string, DailyRecord[]>();
  for (const rec of records) {
    const k = rec.key!;
    let list = dailyIndex.get(k);
    if (!list) {
      list = [];
      dailyIndex.set(k, list);
    }
    list.push(rec);
  }

  let duplicateWaybills = 0;
  for (const list of dailyIndex.values()) {
    if (list.length > 1) duplicateWaybills++;
  }

  return {
    dailyHeaders: canonicalHeaders,
    dailyIndex,
    recordsWithoutWaybill,
    stats: {
      sheets: sheetStats,
      records: records.length,
      recordsWithoutWaybill: recordsWithoutWaybill.length,
      uniqueWaybills: dailyIndex.size,
      duplicateWaybills,
    },
  };
}

function unifiedUnmatchedHeaders(totalHeaders: string[], dailyHeaders: string[]): string[] {
  return [
    '批次',
    '来源工作表',
    '来源行号',
    '问题类型',
    '运单号',
    '原因',
    ...totalHeaders.map((h) => `总表_${h}`),
    ...dailyHeaders.map((h) => `单日_${h}`),
  ];
}

export function runFixedBaseInitial(
  totalWb: ParsedWorkbook,
  dailyWb: ParsedWorkbook,
  dailyFileName: string,
  options?: { totalSheetOverride?: string; strict28Columns?: boolean },
): FixedBaseResult {
  const candidates = inspectTotalCandidates(totalWb);
  if (candidates.length === 0) {
    throw new Error(`总表中没有找到包含“${WAYBILL_HEADER}”的工作表`);
  }

  const chosen = options?.totalSheetOverride
    ? candidates.find((c) => c.sheet === options.totalSheetOverride) ?? candidates[0]
    : candidates[0];

  const { dailyHeaders, dailyIndex, recordsWithoutWaybill, stats: dailyStats } = readDailyIndex(
    dailyWb,
    options?.strict28Columns ?? false,
  );

  const totalHeaders = chosen.headers;
  const totalGrid = totalWb.sheets[chosen.sheet] ?? [];
  const totalWbPos = totalHeaders.indexOf(WAYBILL_HEADER);

  // First pass: count total keys
  const totalKeyCounts = new Map<string, number>();
  const totalRowNumbers = new Map<string, number[]>();
  const totalDataRows: string[][] = [];

  for (let r = chosen.headerRow; r < totalGrid.length; r++) {
    const raw = totalGrid[r] ?? [];
    const values = Array.from({ length: totalHeaders.length }, (_, c) => cleanStr(raw[c]));
    totalDataRows.push(values);
    const key = keyOf(values[totalWbPos]);
    if (key) {
      totalKeyCounts.set(key, (totalKeyCounts.get(key) ?? 0) + 1);
      const nums = totalRowNumbers.get(key) ?? [];
      if (nums.length < 20) {
        nums.push(r + 1);
        totalRowNumbers.set(key, nums);
      }
    }
  }

  const totalDuplicateKeys = new Set<string>();
  for (const [k, cnt] of totalKeyCounts.entries()) {
    if (cnt > 1) totalDuplicateKeys.add(k);
  }

  const mergedRows: CellValue[][] = [];
  const issueRows: CellValue[][] = [];
  const usedRecords = new Set<DailyRecord>();
  let matched = 0;

  for (let idx = 0; idx < totalDataRows.length; idx++) {
    const values = totalDataRows[idx];
    const rowNum = chosen.headerRow + 1 + idx;
    const key = keyOf(values[totalWbPos]);
    if (!key) {
      mergedRows.push([...values, ...dailyHeaders.map(() => '')]);
      continue;
    }

    const matches = dailyIndex.get(key) ?? [];
    if (!totalDuplicateKeys.has(key) && matches.length === 1) {
      const rec = matches[0];
      const dVals = dailyHeaders.map((h) => rec.values[h] ?? '');
      mergedRows.push([...values, ...dVals]);
      usedRecords.add(rec);
      matched++;
    } else {
      mergedRows.push([...values, ...dailyHeaders.map(() => '')]);
      if (totalDuplicateKeys.has(key)) {
        issueRows.push([
          '首次合并',
          '重复运单号',
          chosen.sheet,
          key,
          rowNum,
          '',
          '总表运单号重复',
          `总表该运单号共出现${totalKeyCounts.get(key)}次，未强行写入单日数据`,
        ]);
      } else if (matches.length > 1) {
        for (const rec of matches) {
          issueRows.push([
            '首次合并',
            '重复/冲突',
            rec.sheet,
            key,
            rowNum,
            rec.row,
            '单日表运单号重复',
            '未强行选择其中一条单日记录',
          ]);
        }
      }
    }
  }

  const unmatchedHeaders = unifiedUnmatchedHeaders(totalHeaders, dailyHeaders);
  const unmatchedRows: CellValue[][] = [];
  const dailyWbPos = dailyHeaders.indexOf(WAYBILL_HEADER);
  let unmatchedCount = 0;
  let conflictCount = 0;

  for (const [key, list] of dailyIndex.entries()) {
    for (const rec of list) {
      if (usedRecords.has(rec)) continue;
      let issueType = '未匹配';
      let reason = '单日运单号在月度总表中不存在';
      if (totalKeyCounts.has(key)) {
        issueType = '重复/冲突';
        reason = '总表或单日表中的运单号不唯一，未写入主表';
        conflictCount++;
      } else {
        unmatchedCount++;
      }
      const dVals = dailyHeaders.map((h) => rec.values[h] ?? '');
      unmatchedRows.push([
        '首次合并',
        rec.sheet,
        rec.row,
        issueType,
        keyOf(dVals[dailyWbPos]),
        reason,
        ...totalHeaders.map(() => ''),
        ...dVals,
      ]);
    }
  }

  for (const rec of recordsWithoutWaybill) {
    const dVals = dailyHeaders.map((h) => rec.values[h] ?? '');
    unmatchedRows.push([
      '首次合并',
      rec.sheet,
      rec.row,
      '无运单号',
      '',
      '单日运单号为空，无法匹配',
      ...totalHeaders.map(() => ''),
      ...dVals,
    ]);
  }

  for (const key of Array.from(totalDuplicateKeys).sort()) {
    issueRows.push([
      '首次合并',
      '重复运单号',
      chosen.sheet,
      key,
      (totalRowNumbers.get(key) ?? []).join(','),
      '',
      '总表重复',
      `总表该运单号共出现${totalKeyCounts.get(key)}次`,
    ]);
  }

  const batch = dailyFileName.replace(/\.[^.]+$/, '');
  const summaryRows: CellValue[][] = [
    ['首次合并', dailyFileName, '总表工作表', chosen.sheet, '总表列灰色，单日列黄色'],
    ['首次合并', dailyFileName, '总表数据行数', totalDataRows.length, ''],
    ['首次合并', dailyFileName, '总表有效列数', totalHeaders.length, ''],
    ['首次合并', dailyFileName, '单日有效列数', dailyHeaders.length, ''],
    ['首次合并', dailyFileName, '单日有效运单数', dailyStats.records, ''],
    ['首次合并', dailyFileName, '成功填入数', matched, ''],
    ['首次合并', dailyFileName, '未匹配数', unmatchedCount, ''],
    ['首次合并', dailyFileName, '重复/冲突数', conflictCount, ''],
    ['首次合并', dailyFileName, '无运单号数', recordsWithoutWaybill.length, ''],
    ['首次合并', dailyFileName, '批次标识', batch, '只按运单号精确匹配，清理空白和尾部 .0'],
  ];

  return {
    subMode: 'initial',
    mergedHeaders: [...totalHeaders, ...dailyHeaders],
    mergedRows,
    totalColumnCount: totalHeaders.length,
    dailyColumnCount: dailyHeaders.length,
    unmatchedHeaders,
    unmatchedRows,
    summaryRows,
    issueRows,
    report: {
      subMode: 'initial',
      totalSheet: chosen.sheet,
      metrics: {
        totalRows: totalDataRows.length,
        totalColumns: totalHeaders.length,
        dailyColumns: dailyHeaders.length,
        mergedColumns: totalHeaders.length + dailyHeaders.length,
        matchedOrFilled: matched,
        unmatched: unmatchedCount,
        conflicts: conflictCount,
        noWaybill: recordsWithoutWaybill.length,
      },
    },
  };
}

export function runFixedBaseAppend(
  baseWb: ParsedWorkbook,
  dailyWb: ParsedWorkbook,
  dailyFileName: string,
  options?: { strict28Columns?: boolean },
): FixedBaseResult {
  const { dailyHeaders, dailyIndex, recordsWithoutWaybill, stats: dailyStats } = readDailyIndex(
    dailyWb,
    options?.strict28Columns ?? false,
  );

  if (!baseWb.sheetNames.includes(MERGED_SHEET)) {
    throw new Error(`已有合并结果缺少工作表“${MERGED_SHEET}”`);
  }

  const baseGrid = baseWb.sheets[MERGED_SHEET] ?? [];
  if (baseGrid.length === 0) {
    throw new Error('已有合并结果主表为空');
  }

  const baseHeader = baseGrid[0].map(cleanStr);
  const dailyLen = dailyHeaders.length;
  if (baseHeader.length <= dailyLen) {
    throw new Error('已有合并结果列数不足，无法拆分总表区域与单日区域');
  }

  const totalColCount = baseHeader.length - dailyLen;
  const totalHeaders = baseHeader.slice(0, totalColCount);
  const existingDailyHeaders = baseHeader.slice(totalColCount);
  if (existingDailyHeaders.some((h, i) => h !== dailyHeaders[i])) {
    throw new Error(
      `本次单日表的 ${dailyLen} 列列名/顺序与已有合并结果不一致，不能直接追加`,
    );
  }

  const totalWbPos = totalHeaders.indexOf(WAYBILL_HEADER);
  if (totalWbPos < 0) {
    throw new Error(`已有合并结果总表区域缺少“${WAYBILL_HEADER}”列`);
  }

  // First pass: count base keys
  const baseKeyCounts = new Map<string, number>();
  for (let r = 1; r < baseGrid.length; r++) {
    const k = keyOf(baseGrid[r]?.[totalWbPos]);
    if (k) baseKeyCounts.set(k, (baseKeyCounts.get(k) ?? 0) + 1);
  }
  const baseDupKeys = new Set<string>();
  for (const [k, cnt] of baseKeyCounts.entries()) {
    if (cnt > 1) baseDupKeys.add(k);
  }

  // Copy auxiliary sheets if present
  const unmatchedHeaders = unifiedUnmatchedHeaders(totalHeaders, dailyHeaders);
  const unmatchedRows: CellValue[][] = [];
  if (baseWb.sheetNames.includes(UNMATCHED_SHEET)) {
    const ug = baseWb.sheets[UNMATCHED_SHEET] ?? [];
    for (let r = 1; r < ug.length; r++) unmatchedRows.push([...(ug[r] ?? [])]);
  }
  const summaryRows: CellValue[][] = [];
  if (baseWb.sheetNames.includes(SUMMARY_SHEET)) {
    const sg = baseWb.sheets[SUMMARY_SHEET] ?? [];
    for (let r = 1; r < sg.length; r++) summaryRows.push([...(sg[r] ?? [])]);
  }
  const issueRows: CellValue[][] = [];
  if (baseWb.sheetNames.includes(ISSUE_SHEET)) {
    const ig = baseWb.sheets[ISSUE_SHEET] ?? [];
    for (let r = 1; r < ig.length; r++) issueRows.push([...(ig[r] ?? [])]);
  }

  const batch = dailyFileName.replace(/\.[^.]+$/, '');
  const mergedRows: CellValue[][] = [];
  const usedRecords = new Set<DailyRecord>();
  let filled = 0;
  let conflicts = 0;

  for (let r = 1; r < baseGrid.length; r++) {
    const rawRow = baseGrid[r] ?? [];
    const values = Array.from({ length: baseHeader.length }, (_, c) => cleanStr(rawRow[c]));
    const rowNumber = r + 1;
    const key = keyOf(values[totalWbPos]);
    const matches = key ? dailyIndex.get(key) ?? [] : [];
    const existingDaily = values.slice(totalColCount).some((v) => v !== '');

    if (key && baseDupKeys.has(key)) {
      mergedRows.push(values);
      for (const rec of matches) {
        conflicts++;
        usedRecords.add(rec);
        issueRows.push([
          batch,
          '重复/冲突',
          rec.sheet,
          key,
          rowNumber,
          rec.row,
          '已有合并结果总表运单号重复',
          '未强行决定写入哪一行',
        ]);
      }
      continue;
    }

    if (matches.length === 1 && !existingDaily) {
      const rec = matches[0];
      const dVals = dailyHeaders.map((h) => rec.values[h] ?? '');
      mergedRows.push([...values.slice(0, totalColCount), ...dVals]);
      usedRecords.add(rec);
      filled++;
    } else {
      mergedRows.push(values);
      if (matches.length > 0) {
        conflicts += matches.length;
        for (const rec of matches) {
          usedRecords.add(rec);
          issueRows.push([
            batch,
            '重复/冲突',
            rec.sheet,
            key,
            rowNumber,
            rec.row,
            matches.length === 1 ? '原单日区域已有数据' : '本次单日运单号重复',
            '未覆盖已有数据',
          ]);
        }
      }
    }
  }

  let unmatchedCount = 0;
  const dailyWbPos = dailyHeaders.indexOf(WAYBILL_HEADER);
  for (const [key, list] of dailyIndex.entries()) {
    for (const rec of list) {
      if (usedRecords.has(rec)) continue;
      let issueType = '未匹配';
      let reason = '单日运单号在已有合并结果中不存在';
      if (baseKeyCounts.has(key)) {
        issueType = '重复/冲突';
        reason = '运单号已存在但本次未能唯一写入';
        conflicts++;
      } else {
        unmatchedCount++;
      }
      const dVals = dailyHeaders.map((h) => rec.values[h] ?? '');
      unmatchedRows.push([
        batch,
        rec.sheet,
        rec.row,
        issueType,
        keyOf(dVals[dailyWbPos]),
        reason,
        ...totalHeaders.map(() => ''),
        ...dVals,
      ]);
    }
  }

  for (const rec of recordsWithoutWaybill) {
    const dVals = dailyHeaders.map((h) => rec.values[h] ?? '');
    unmatchedRows.push([
      batch,
      rec.sheet,
      rec.row,
      '无运单号',
      '',
      '单日运单号为空，无法匹配',
      ...totalHeaders.map(() => ''),
      ...dVals,
    ]);
  }

  const baseRowsCount = baseGrid.length - 1;
  summaryRows.push(
    [batch, dailyFileName, '基础合并结果行数', baseRowsCount, '只填入已有单日区域，不覆盖已有数据'],
    [batch, dailyFileName, '本次单日有效运单数', dailyStats.records, ''],
    [batch, dailyFileName, '本次成功填入数', filled, ''],
    [batch, dailyFileName, '本次未匹配数', unmatchedCount, ''],
    [batch, dailyFileName, '本次冲突数', conflicts, ''],
    [batch, dailyFileName, '本次无运单号数', recordsWithoutWaybill.length, ''],
  );

  return {
    subMode: 'append',
    mergedHeaders: baseHeader,
    mergedRows,
    totalColumnCount: totalColCount,
    dailyColumnCount: dailyLen,
    unmatchedHeaders,
    unmatchedRows,
    summaryRows,
    issueRows,
    report: {
      subMode: 'append',
      metrics: {
        totalRows: baseRowsCount,
        totalColumns: totalColCount,
        dailyColumns: dailyLen,
        mergedColumns: baseHeader.length,
        matchedOrFilled: filled,
        unmatched: unmatchedCount,
        conflicts,
        noWaybill: recordsWithoutWaybill.length,
      },
    },
  };
}

export function buildFixedBaseSheetSpecs(res: FixedBaseResult): StyledSheetSpec[] {
  const mergedFills = [
    ...Array(res.totalColumnCount).fill('FFD9D9D9'),
    ...Array(res.dailyColumnCount).fill('FFFFF2CC'),
  ];
  const grayFill = (len: number) => Array(len).fill('FFD9D9D9');
  const sumHeaders = ['批次', '来源文件', '项目', '结果', '备注'];
  const issueHeaders = ['批次', '问题类型', '来源', '运单号', '总表行号', '单日表行号', '原因', '详细说明'];

  return [
    {
      name: MERGED_SHEET,
      headers: res.mergedHeaders,
      rows: res.mergedRows,
      headerFills: mergedFills,
      isLarge: true,
    },
    {
      name: UNMATCHED_SHEET,
      headers: res.unmatchedHeaders,
      rows: res.unmatchedRows,
      headerFills: grayFill(res.unmatchedHeaders.length),
      isLarge: res.unmatchedRows.length > 3000,
    },
    {
      name: SUMMARY_SHEET,
      headers: sumHeaders,
      rows: res.summaryRows,
      headerFills: grayFill(sumHeaders.length),
      isLarge: false,
    },
    {
      name: ISSUE_SHEET,
      headers: issueHeaders,
      rows: res.issueRows,
      headerFills: grayFill(issueHeaders.length),
      isLarge: res.issueRows.length > 3000,
    },
  ];
}
