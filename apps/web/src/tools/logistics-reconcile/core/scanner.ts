import { cleanStr, type ParsedWorkbook } from '../../../platform/excel/excelIo';
import {
  TABLE_A,
  TABLE_B,
  TABLE_C,
  type AggType,
  type LogisticsConfig,
  type TableColumnSpec,
  type TableRoleName,
} from '../schema';

export interface DetectedFileInfo {
  id: string;
  name: string;
  role: TableRoleName | null;
  shop: string;
  rowCount: number;
  headers: string[];
}

export interface SimilarGroupSuggestion {
  shortName: string;
  longName: string;
}

export interface TotalSheetCandidate {
  sheet: string;
  headerRow: number; // 1-based
  headers: string[];
  score: number;
  rows: number;
}

const REFUND_MONEY_KEYWORDS = ['退商品金额', '退运费金额'];
const GENERAL_MONEY_KEYWORDS = ['应付金额', '商品运费', '金额', '费用', '实付'];

export function inferDefaultAgg(tableName: TableRoleName, colName: string): AggType {
  if (tableName === TABLE_B && REFUND_MONEY_KEYWORDS.some((k) => colName.includes(k))) {
    return 'sum_refunded';
  }
  if (
    GENERAL_MONEY_KEYWORDS.some((k) => colName.includes(k)) &&
    !colName.includes('税费') &&
    !colName.includes('优惠')
  ) {
    return 'sum';
  }
  return 'join';
}

export function matchTableName(
  filename: string,
  tables: LogisticsConfig['tables'],
): TableRoleName | null {
  const stem = filename.replace(/\.[^.]+$/, '');
  const ordered = (
    Object.entries(tables) as Array<[TableRoleName, LogisticsConfig['tables'][TableRoleName]]>
  ).sort((a, b) => {
    const exA = a[1].exclude_keyword ? 1 : 0;
    const exB = b[1].exclude_keyword ? 1 : 0;
    if (exA !== exB) return exA - exB;
    return (b[1].file_keyword?.length ?? 0) - (a[1].file_keyword?.length ?? 0);
  });

  for (const [tname, rule] of ordered) {
    const kw = rule.file_keyword;
    const ex = rule.exclude_keyword;
    if (kw && stem.includes(kw) && (!ex || !stem.includes(ex))) {
      return tname;
    }
  }
  return null;
}

export function detectShop(filename: string, shopAliases: Record<string, string[]>): string {
  const stem = filename.replace(/\.[^.]+$/, '');
  for (const [stdShop, aliases] of Object.entries(shopAliases)) {
    for (const alias of aliases) {
      if (alias && stem.includes(alias)) return stdShop;
    }
  }
  const cleaned = stem
    .replace(/(包裹中心导出|包裹中心|包裹|售后单|售后|退回|xlsx|xls|[0-9\-_\s()（）])+/gi, '')
    .trim();
  return cleaned || '默认分组';
}

/**
 * Purely generic prefix/substring detector to suggest merging accidental filename
 * truncations (e.g. a shorter stem that is a prefix of another group name).
 */
export function detectSimilarGroups(groups: string[]): SimilarGroupSuggestion[] {
  const uniq = Array.from(new Set(groups.map((g) => g.trim()).filter(Boolean))).sort(
    (a, b) => a.length - b.length,
  );
  const suggestions: SimilarGroupSuggestion[] = [];
  for (let i = 0; i < uniq.length; i++) {
    const shortName = uniq[i];
    if (shortName.length < 2 || shortName === '默认分组') continue;
    for (let j = i + 1; j < uniq.length; j++) {
      const longName = uniq[j];
      if (longName.startsWith(shortName)) {
        suggestions.push({ shortName, longName });
        break;
      }
    }
  }
  return suggestions;
}

export function gridToRecords(grid: string[][], sourceFilename: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  if (grid.length === 0) return { headers: [], rows: [] };
  const rawHeaders = grid[0].map((h, i) => cleanStr(h) || `未命名列${i + 1}`);
  const headers: string[] = [];
  const used = new Set<string>();
  for (const h of rawHeaders) {
    let candidate = h;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${h}_${suffix++}`;
    }
    used.add(candidate);
    headers.push(candidate);
  }

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < grid.length; r++) {
    const rowArr = grid[r];
    if (!rowArr || rowArr.every((v) => !cleanStr(v))) continue;
    const rec: Record<string, string> = { __来源文件__: sourceFilename };
    for (let c = 0; c < headers.length; c++) {
      rec[headers[c]] = cleanStr(rowArr[c]);
    }
    rows.push(rec);
  }
  return { headers, rows };
}

export function scanTablesIntoConfig(
  parsedFiles: Array<{
    id: string;
    name: string;
    workbook: ParsedWorkbook;
    roleOverride?: TableRoleName;
    shopOverride?: string;
  }>,
  currentConfig: LogisticsConfig,
): {
  updatedConfig: LogisticsConfig;
  detectedFiles: DetectedFileInfo[];
  shopNames: string[];
} {
  const next = structuredClone(currentConfig);
  const rowsByTable: Record<TableRoleName, Record<string, string>[]> = {
    包裹中心导出: [],
    售后单: [],
    退回表: [],
  };
  const colsOrderByTable: Record<TableRoleName, string[]> = {
    包裹中心导出: [],
    售后单: [],
    退回表: [],
  };
  const colsSeenByTable: Record<TableRoleName, Set<string>> = {
    包裹中心导出: new Set(),
    售后单: new Set(),
    退回表: new Set(),
  };

  const detectedFiles: DetectedFileInfo[] = [];
  const shopSet = new Set<string>();

  for (const f of parsedFiles) {
    if (f.name.startsWith('~$')) continue;
    const firstSheetName = f.workbook.sheetNames[0];
    const grid = firstSheetName ? f.workbook.sheets[firstSheetName] ?? [] : [];
    const { headers, rows } = gridToRecords(grid, f.name);
    const role = f.roleOverride ?? matchTableName(f.name, next.tables);
    const shop = f.shopOverride?.trim() || detectShop(f.name, next.shop_aliases);

    detectedFiles.push({
      id: f.id,
      name: f.name,
      role,
      shop,
      rowCount: rows.length,
      headers,
    });

    if (!role) continue;
    shopSet.add(shop);
    for (const h of headers) {
      if (!colsSeenByTable[role].has(h)) {
        colsSeenByTable[role].add(h);
        colsOrderByTable[role].push(h);
      }
    }
    rowsByTable[role].push(...rows);
  }

  for (const tname of [TABLE_A, TABLE_B, TABLE_C] as const) {
    const allRows = rowsByTable[tname];
    const realCols = colsOrderByTable[tname];
    const oldCols = next.tables[tname].columns;

    // If all files for this table were removed, clear its scanned columns cleanly
    if (realCols.length === 0) {
      next.tables[tname].columns = [];
      continue;
    }

    const nRows = allRows.length;
    const metaMap = new Map<
      string,
      { nonEmptyRate: string; nunique: number; sample: string }
    >();

    for (const col of realCols) {
      let nonEmptyCount = 0;
      const uniq = new Set<string>();
      let firstSample = '';
      for (const r of allRows) {
        const val = cleanStr(r[col]);
        if (val && val !== '-') {
          nonEmptyCount++;
          uniq.add(val);
          if (!firstSample) firstSample = val.slice(0, 50);
        }
      }
      const rate = nRows > 0 ? ((nonEmptyCount / nRows) * 100).toFixed(1) : '0.0';
      metaMap.set(col, {
        nonEmptyRate: `${rate}%`,
        nunique: uniq.size,
        sample: firstSample,
      });
    }

    const merged: TableColumnSpec[] = [];
    const seen = new Set<string>();
    const realSet = new Set(realCols);

    for (const oc of oldCols) {
      if (!realSet.has(oc.name)) continue;
      seen.add(oc.name);
      const m = metaMap.get(oc.name)!;
      merged.push({
        name: oc.name,
        keep: oc.keep,
        alias: oc.alias,
        agg: oc.agg || inferDefaultAgg(tname, oc.name),
        non_empty_rate: m.nonEmptyRate,
        nunique: m.nunique,
        sample: m.sample,
      });
    }

    for (const cname of realCols) {
      if (seen.has(cname)) continue;
      const m = metaMap.get(cname)!;
      merged.push({
        name: cname,
        keep: true,
        alias: '',
        agg: inferDefaultAgg(tname, cname),
        non_empty_rate: m.nonEmptyRate,
        nunique: m.nunique,
        sample: m.sample,
      });
    }

    next.tables[tname].columns = merged;
  }

  return {
    updatedConfig: next,
    detectedFiles,
    shopNames: Array.from(shopSet),
  };
}

// =====================================================================
// B4 Total-Sheet Candidate Scoring (Ported from merge_by_waybill.py)
// =====================================================================

const TOTAL_PREFERRED_HEADERS = new Set([
  '账单日期',
  '结算对象',
  '目的地省',
  '结算重量',
  '中转费/快递费（元）',
  '面单账号名称',
  '订单来源',
]);
const TOTAL_EXCLUDED_NAME_WORDS = ['拦截', '汇总', '合计', '说明'];
const WAYBILL_HEADER = '运单号';

export function findHeaderRow(
  grid: string[][],
  requiredHeaders: string[],
): { headerRow: number; headers: string[] } | null {
  const limit = Math.min(30, grid.length);
  for (let i = 0; i < limit; i++) {
    const row = grid[i].map(cleanStr);
    if (requiredHeaders.every((req) => row.includes(req))) {
      return { headerRow: i + 1, headers: row };
    }
  }
  return null;
}

export function lastHeaderPosition(headers: string[]): number {
  let last = -1;
  for (let i = 0; i < headers.length; i++) {
    if (headers[i]) last = i;
  }
  return last + 1;
}

export function inspectTotalCandidates(wb: ParsedWorkbook): TotalSheetCandidate[] {
  const candidates: TotalSheetCandidate[] = [];
  for (const sheetName of wb.sheetNames) {
    const grid = wb.sheets[sheetName] ?? [];
    const found = findHeaderRow(grid, [WAYBILL_HEADER]);
    if (!found) continue;
    const effectiveCount = lastHeaderPosition(found.headers);
    const headers = found.headers.slice(0, effectiveCount);
    if (headers.length === 0 || headers.some((h) => !h)) continue;

    let preferredCount = 0;
    for (const h of headers) {
      if (TOTAL_PREFERRED_HEADERS.has(h)) preferredCount++;
    }
    const excluded = TOTAL_EXCLUDED_NAME_WORDS.some((w) => sheetName.includes(w));
    let score = preferredCount * 10 + Math.min(effectiveCount, 20);
    if (headers.includes('结算重量')) score += 30;
    if (headers.includes('中转费/快递费（元）')) score += 30;
    if (headers.includes('账单日期')) score += 15;
    if (excluded) score -= 100;

    candidates.push({
      sheet: sheetName,
      headerRow: found.headerRow,
      headers,
      score,
      rows: Math.max(grid.length - found.headerRow, 0),
    });
  }

  return candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.rows - a.rows));
}
