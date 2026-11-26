import {
  cleanStr,
  joinUnique,
  parseMoney,
  type BoundaryColSpec,
  type CellValue,
  type GroupBannerSpec,
  type StyledSheetSpec,
} from '../../../platform/excel/excelIo';
import {
  DEFAULT_TABLE_LABELS,
  TABLE_A,
  TABLE_C,
  type AggType,
  type JoinType,
  type LogisticsConfig,
  type TableColumnSpec,
  type TableDisplayLabels,
  type TableRoleName,
} from '../schema';

export const INTERNAL_KEY = '__merge_key__';
export const SHEET_SUMMARY = '汇总概览';
export const SHEET_ANOMALY = '退回异常清单';
export const SHEET_RETURN = '退回比对结果';
export const SHEET_MASTER = '2合1_主表(一单一行)';
export const SHEET_DETAIL = '2合1_明细表';

export interface PreparedRow {
  [key: string]: string | number | boolean;
  __merge_key__: string;
  __valid_key__: boolean;
  __is_combined__: string;
  __key_split_cnt__: number;
}

export interface PrepStats {
  raw_rows: number;
  after_dedup_rows: number;
  dedup_merged_rows: number;
  combined_rows: number;
  after_explode_rows: number;
  valid_key_rows: number;
  null_key_rows: number;
  unique_valid_keys: number;
}

export interface ResolvedSpec {
  name: string;
  out: string;
  agg: AggType;
  final: string;
}

export interface AsMetaEntry {
  key: string;
  asCnt: number;
  hasRefunded: boolean;
  hasInProgress: boolean;
  hasExchangeOk: boolean;
  refundedGoodsAmt: number;
}

export interface TableColumnZones {
  sysCount: number;
  aCount: number;
  bCount: number;
  cCount?: number;
}

export interface ShopTwoInOneResult {
  shop: string;
  hasTableC: boolean;
  masterHeaders: string[];
  masterRows: CellValue[][];
  masterZones: TableColumnZones;
  detailHeaders: string[];
  detailRows: CellValue[][];
  detailZones: TableColumnZones;
  returnHeaders: string[];
  returnRows: CellValue[][];
  returnZones: TableColumnZones;
  anomalyHeaders: string[];
  anomalyRows: CellValue[][];
  summaryRows: CellValue[][];
  mergeOnlySummaryRows: CellValue[][];
  stats: {
    masterTotalKeys: number;
    bothMatched: number;
    onlyLeft: number;
    onlyRight: number;
    multiLeft: number;
    multiRight: number;
    m2mKeys: number;
    detailTotalRows: number;
    retRows: number;
    retUniqueKeys: number;
    anomalyTotal: number;
    reverseOnlyIn2in1Ret: number;
    retRefundedGoodsAmount: number;
    conclusionCounts: Record<string, number>;
  };
}

export function normalizeKeySpec(keySpec: string | string[]): string[] {
  if (typeof keySpec === 'string') {
    const trimmed = keySpec.trim();
    return trimmed ? [trimmed] : [];
  }
  return keySpec.map((k) => cleanStr(k)).filter(Boolean);
}

export function splitKeyValues(cell: string, delim: string, nullValues: Set<string>): string[] {
  const s = cleanStr(cell);
  if (!s || nullValues.has(s)) return [];
  if (!delim) return [s];

  let patternChars = delim;
  if (delim.includes(',') && !delim.includes('，')) patternChars += '，';
  if (delim.includes(';') && !delim.includes('；')) patternChars += '；';

  const escaped = patternChars.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pat = new RegExp(`[${escaped}]+`);
  const parts = s
    .split(pat)
    .map((p) => p.trim())
    .filter((p) => p && !nullValues.has(p));

  const seen = new Set<string>();
  const uniq: string[] = [];
  for (const p of parts) {
    if (!seen.has(p)) {
      seen.add(p);
      uniq.push(p);
    }
  }
  return uniq;
}

export function prepareDynamicTable(
  rawRows: Record<string, string>[],
  rawColumns: string[],
  tableName: TableRoleName,
  keySpec: string | string[],
  splitDelim: string,
  dedupBy: string[],
  nullValues: Set<string>,
): { rows: PreparedRow[]; columns: string[]; stats: PrepStats } {
  const stats: PrepStats = {
    raw_rows: rawRows.length,
    after_dedup_rows: 0,
    dedup_merged_rows: 0,
    combined_rows: 0,
    after_explode_rows: 0,
    valid_key_rows: 0,
    null_key_rows: 0,
    unique_valid_keys: 0,
  };

  if (rawRows.length === 0) {
    return { rows: [], columns: [], stats };
  }

  const keys = normalizeKeySpec(keySpec);
  if (keys.length === 0) {
    throw new Error(`[${tableName}] 未配置对齐列！`);
  }
  for (const k of keys) {
    if (!rawColumns.includes(k)) {
      throw new Error(
        `[${tableName}] 所选对齐列 '${k}' 在表格中不存在！可用列: ${rawColumns.slice(0, 15).join(', ')}`,
      );
    }
  }

  let workingRows: Record<string, string>[] = rawRows.map((r) => ({ ...r }));
  const validDedup = dedupBy.filter((c) => rawColumns.includes(c));
  if (validDedup.length > 0) {
    const otherCols = rawColumns.filter((c) => !validDedup.includes(c));
    const grouped = new Map<string, Record<string, string>[]>();
    for (const row of workingRows) {
      const sig = validDedup.map((c) => cleanStr(row[c])).join('\u0000');
      let list = grouped.get(sig);
      if (!list) {
        list = [];
        grouped.set(sig, list);
      }
      list.push(row);
    }
    const deduped: Record<string, string>[] = [];
    for (const group of grouped.values()) {
      if (group.length === 1) {
        deduped.push(group[0]);
      } else {
        const merged: Record<string, string> = { ...group[0] };
        for (const col of otherCols) {
          merged[col] = joinUnique(
            group.map((g) => g[col]),
            ' / ',
            false,
          );
        }
        deduped.push(merged);
      }
    }
    workingRows = deduped;
  }

  stats.after_dedup_rows = workingRows.length;
  stats.dedup_merged_rows = stats.raw_rows - stats.after_dedup_rows;

  let exploded: PreparedRow[] = [];
  if (keys.length === 1) {
    const kcol = keys[0];
    if (splitDelim) {
      for (const row of workingRows) {
        const parts = splitKeyValues(cleanStr(row[kcol]), splitDelim, nullValues);
        const cnt = parts.length;
        const isComb = cnt > 1 ? '是' : '否';
        if (cnt > 1) stats.combined_rows++;
        const targets = parts.length > 0 ? parts : [''];
        for (const keyVal of targets) {
          exploded.push({
            ...row,
            [INTERNAL_KEY]: cleanStr(keyVal),
            __valid_key__: cleanStr(keyVal) !== '',
            __is_combined__: isComb,
            __key_split_cnt__: cnt,
          });
        }
      }
    } else {
      for (const row of workingRows) {
        const rawVal = cleanStr(row[kcol]);
        const keyVal = nullValues.has(rawVal) ? '' : rawVal;
        exploded.push({
          ...row,
          [INTERNAL_KEY]: keyVal,
          __valid_key__: keyVal !== '',
          __is_combined__: '否',
          __key_split_cnt__: keyVal ? 1 : 0,
        });
      }
    }
  } else {
    for (const row of workingRows) {
      const vals = keys.map((k) => cleanStr(row[k]));
      const hasNull = vals.some((v) => nullValues.has(v));
      const keyVal = hasNull ? '' : vals.join(' | ');
      exploded.push({
        ...row,
        [INTERNAL_KEY]: keyVal,
        __valid_key__: keyVal !== '',
        __is_combined__: '否',
        __key_split_cnt__: keyVal ? 1 : 0,
      });
    }
  }

  if (rawColumns.includes('运单号') && (tableName === TABLE_A || tableName === TABLE_C)) {
    const seenPair = new Set<string>();
    const nextRows: PreparedRow[] = [];
    for (const row of exploded) {
      if (!row.__valid_key__) {
        nextRows.push(row);
        continue;
      }
      const pair = `${row.__merge_key__}\u0000${cleanStr(row['运单号'])}`;
      if (!seenPair.has(pair)) {
        seenPair.add(pair);
        nextRows.push(row);
      }
    }
    exploded = nextRows;
  }

  const uniqValid = new Set<string>();
  let validCnt = 0;
  let nullCnt = 0;
  for (const row of exploded) {
    if (row.__valid_key__) {
      validCnt++;
      uniqValid.add(row.__merge_key__);
    } else {
      nullCnt++;
    }
  }

  stats.after_explode_rows = exploded.length;
  stats.valid_key_rows = validCnt;
  stats.null_key_rows = nullCnt;
  stats.unique_valid_keys = uniqValid.size;

  return { rows: exploded, columns: rawColumns, stats };
}

export function getKeptColumnSpecs(
  colsConfig: TableColumnSpec[],
  availableCols: string[],
): Array<{ name: string; out: string; agg: AggType }> {
  const availSet = new Set(availableCols);
  const seen = new Set<string>();
  const specs: Array<{ name: string; out: string; agg: AggType }> = [];
  for (const item of colsConfig) {
    if (!item.keep) continue;
    const cname = cleanStr(item.name);
    if (!cname || !availSet.has(cname) || seen.has(cname)) continue;
    seen.add(cname);
    specs.push({
      name: cname,
      out: cleanStr(item.alias) || cname,
      agg: item.agg || 'join',
    });
  }
  // Fallback: if user hasn't scanned/configured columns yet, keep all available columns
  if (colsConfig.length === 0) {
    for (const cname of availableCols) {
      specs.push({ name: cname, out: cname, agg: 'join' });
    }
  }
  return specs;
}

export function resolveColumnCollisions(
  leftSpecs: Array<{ name: string; out: string; agg: AggType }>,
  rightSpecs: Array<{ name: string; out: string; agg: AggType }>,
  leftPrefix: string,
  rightPrefix: string,
  reservedNames: Set<string>,
): [ResolvedSpec[], ResolvedSpec[]] {
  const leftOuts = new Set(leftSpecs.map((s) => s.out));
  const rightOuts = new Set(rightSpecs.map((s) => s.out));
  const overlap = new Set<string>();
  for (const o of leftOuts) {
    if (rightOuts.has(o)) overlap.add(o);
  }

  const fixList = (
    specs: Array<{ name: string; out: string; agg: AggType }>,
    prefix: string,
  ): ResolvedSpec[] => {
    const used = new Set(reservedNames);
    const result: ResolvedSpec[] = [];
    for (const s of specs) {
      let out = s.out;
      if (overlap.has(out) || reservedNames.has(out) || used.has(out)) {
        out = `${prefix}_${out}`;
      }
      while (used.has(out)) {
        out = `${out}_2`;
      }
      used.add(out);
      result.push({ ...s, final: out });
    }
    return result;
  };

  return [fixList(leftSpecs, leftPrefix), fixList(rightSpecs, rightPrefix)];
}

function aggregateTableByKey(
  rows: PreparedRow[],
  colSpecs: ResolvedSpec[],
  countColName: string,
): {
  byKey: Map<string, Record<string, string | number>>;
  headers: string[];
  intCols: Set<string>;
  floatCols: Set<string>;
} {
  const valid = rows.filter((r) => r.__valid_key__);
  const headers = [countColName, ...colSpecs.map((s) => s.final)];
  const intCols = new Set<string>([countColName]);
  const floatCols = new Set<string>();
  for (const s of colSpecs) {
    if (s.agg === 'sum' || s.agg === 'sum_refunded') floatCols.add(s.final);
    else if (s.agg === 'count' || s.agg === 'nunique') intCols.add(s.final);
  }

  const byKey = new Map<string, Record<string, string | number>>();
  if (valid.length === 0) return { byKey, headers, intCols, floatCols };

  const timeCol =
    '售后申请时间' in valid[0] ? '售后申请时间' : '发货时间' in valid[0] ? '发货时间' : null;
  const sorted = [...valid];
  if (timeCol) {
    sorted.sort((a, b) => {
      if (a.__merge_key__ !== b.__merge_key__) {
        return a.__merge_key__ < b.__merge_key__ ? -1 : 1;
      }
      const ta = cleanStr(a[timeCol]);
      const tb = cleanStr(b[timeCol]);
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
  }

  const groups = new Map<string, PreparedRow[]>();
  for (const r of sorted) {
    let g = groups.get(r.__merge_key__);
    if (!g) {
      g = [];
      groups.set(r.__merge_key__, g);
    }
    g.push(r);
  }

  for (const [key, g] of groups.entries()) {
    const out: Record<string, string | number> = { [countColName]: g.length };
    const refundedFlags = g.map((r) => {
      const hasRefundCols = '售后状态' in r || '商家退款时间' in r;
      if (!hasRefundCols) return true;
      const st = cleanStr(r['售后状态']);
      const rt = cleanStr(r['商家退款时间']);
      return st.includes('退款成功') || rt !== '';
    });

    for (const s of colSpecs) {
      const cname = s.name;
      const fname = s.final;
      const vals = g.map((r) => cleanStr(r[cname]));

      if (s.agg === 'sum') {
        let sum = 0;
        for (const v of vals) sum += parseMoney(v);
        out[fname] = Math.round(sum * 100) / 100;
      } else if (s.agg === 'sum_refunded') {
        let sum = 0;
        for (let i = 0; i < g.length; i++) {
          if (refundedFlags[i]) sum += parseMoney(vals[i]);
        }
        out[fname] = Math.round(sum * 100) / 100;
      } else if (s.agg === 'first') {
        const ne = vals.filter((x) => x && x !== '-');
        out[fname] = ne[0] ?? '';
      } else if (s.agg === 'last') {
        const ne = vals.filter((x) => x && x !== '-');
        out[fname] = ne[ne.length - 1] ?? '';
      } else if (s.agg === 'min') {
        const ne = vals.filter((x) => x && x !== '-');
        out[fname] = ne.length > 0 ? ne.reduce((a, b) => (a < b ? a : b)) : '';
      } else if (s.agg === 'max') {
        const ne = vals.filter((x) => x && x !== '-');
        out[fname] = ne.length > 0 ? ne.reduce((a, b) => (a > b ? a : b)) : '';
      } else if (s.agg === 'count') {
        out[fname] = vals.filter((x) => x && x !== '-').length;
      } else if (s.agg === 'nunique') {
        out[fname] = new Set(vals.filter((x) => x && x !== '-')).size;
      } else {
        out[fname] = joinUnique(vals);
      }
    }
    byKey.set(key, out);
  }

  return { byKey, headers, intCols, floatCols };
}

export function computeInternalAsMeta(rightRows: PreparedRow[]): Map<string, AsMetaEntry> {
  const map = new Map<string, AsMetaEntry>();
  const valid = rightRows.filter((r) => r.__valid_key__);
  const groups = new Map<string, PreparedRow[]>();
  for (const r of valid) {
    let g = groups.get(r.__merge_key__);
    if (!g) {
      g = [];
      groups.set(r.__merge_key__, g);
    }
    g.push(r);
  }

  for (const [key, g] of groups.entries()) {
    let hasRefunded = false;
    let hasInProgress = false;
    let hasExchangeOk = false;
    let refundedGoodsAmt = 0;

    for (const r of g) {
      const st = cleanStr(r['售后状态']);
      const rt = cleanStr(r['商家退款时间']);
      const amt = parseMoney(r['退商品金额（元）']);
      const isRef = st.includes('退款成功') || rt !== '';
      const isClosed = /关闭|拒绝/.test(st);
      const isExch = st.includes('换货成功');
      const isProg = !(isRef || isClosed || isExch);

      if (isRef) {
        hasRefunded = true;
        refundedGoodsAmt += amt;
      }
      if (isProg) hasInProgress = true;
      if (isExch) hasExchangeOk = true;
    }

    map.set(key, {
      key,
      asCnt: g.length,
      hasRefunded,
      hasInProgress,
      hasExchangeOk,
      refundedGoodsAmt: Math.round(refundedGoodsAmt * 100) / 100,
    });
  }
  return map;
}

export function runTwoInOneForShop(
  shop: string,
  leftRaw: Record<string, string>[],
  leftCols: string[],
  rightRaw: Record<string, string>[],
  rightCols: string[],
  retRaw: Record<string, string>[],
  retCols: string[],
  config: LogisticsConfig,
): ShopTwoInOneResult {
  const m = config.merge;
  const nullValues = new Set(m.null_key_values);
  const leftName = m.left_table;
  const rightName = m.right_table;
  const compareName = m.compare_table;
  const labels = config.tableLabels ?? DEFAULT_TABLE_LABELS;
  const leftShort = labels.A || '表A';
  const rightShort = labels.B || '表B';
  const unifiedKeyCol = cleanStr(m.unified_key_name) || '对齐单号';
  const joinType: JoinType = m.join_type;
  const hasTableC = retRaw.length > 0;

  const leftPrep = prepareDynamicTable(
    leftRaw,
    leftCols,
    leftName,
    m.left_key,
    m.left_split_delim,
    m.left_dedup_by,
    nullValues,
  );
  const rightPrep = prepareDynamicTable(
    rightRaw,
    rightCols,
    rightName,
    m.right_key,
    m.right_split_delim,
    m.right_dedup_by,
    nullValues,
  );
  const retPrep = hasTableC
    ? prepareDynamicTable(
        retRaw,
        retCols,
        compareName,
        m.compare_key,
        m.compare_split_delim,
        m.compare_dedup_by,
        nullValues,
      )
    : {
        rows: [] as PreparedRow[],
        columns: [] as string[],
        stats: {
          raw_rows: 0,
          after_dedup_rows: 0,
          dedup_merged_rows: 0,
          combined_rows: 0,
          after_explode_rows: 0,
          valid_key_rows: 0,
          null_key_rows: 0,
          unique_valid_keys: 0,
        },
      };

  const leftSpecsRaw = getKeptColumnSpecs(config.tables[leftName].columns, leftPrep.columns);
  const rightSpecsRaw = getKeptColumnSpecs(config.tables[rightName].columns, rightPrep.columns);
  const retSpecsRaw = hasTableC
    ? getKeptColumnSpecs(config.tables[compareName].columns, retPrep.columns)
    : [];

  const retKeySet = new Set<string>();
  for (const r of retPrep.rows) {
    if (r.__valid_key__) retKeySet.add(r.__merge_key__);
  }

  const masterSysCols = new Set([
    unifiedKeyCol,
    INTERNAL_KEY,
    '分组/店铺',
    '匹配状态',
    '是否在比对表',
    `表A_记录数`,
    `表B_记录数`,
  ]);
  const detailSysCols = new Set([
    unifiedKeyCol,
    INTERNAL_KEY,
    '分组/店铺',
    '匹配状态',
    '是否在比对表',
    '是否多对多展开',
    '是否合单(表A)',
    '合单键数(表A)',
  ]);
  const reserved = new Set([...masterSysCols, ...detailSysCols]);

  const [leftSpecs, rightSpecs] = resolveColumnCollisions(
    leftSpecsRaw,
    rightSpecsRaw,
    '表A',
    '表B',
    reserved,
  );

  // 1. Master (1 key = 1 row)
  const leftCountCol = `表A_记录数`;
  const rightCountCol = `表B_记录数`;
  const leftAgg = aggregateTableByKey(leftPrep.rows, leftSpecs, leftCountCol);
  const rightAgg = aggregateTableByKey(rightPrep.rows, rightSpecs, rightCountCol);

  const allKeys = new Set<string>();
  if (joinType === 'outer') {
    for (const k of leftAgg.byKey.keys()) allKeys.add(k);
    for (const k of rightAgg.byKey.keys()) allKeys.add(k);
  } else if (joinType === 'left') {
    for (const k of leftAgg.byKey.keys()) allKeys.add(k);
  } else if (joinType === 'right') {
    for (const k of rightAgg.byKey.keys()) allKeys.add(k);
  } else {
    for (const k of leftAgg.byKey.keys()) {
      if (rightAgg.byKey.has(k)) allKeys.add(k);
    }
  }

  const labelOnlyA = `仅${leftShort}`;
  const labelOnlyB = `仅${rightShort}`;
  const statusRank: Record<string, number> = {
    两表均命中: 0,
    [labelOnlyA]: 1,
    [labelOnlyB]: 2,
  };

  const masterFront = hasTableC
    ? [unifiedKeyCol, '分组/店铺', '匹配状态', '是否在比对表']
    : [unifiedKeyCol, '分组/店铺', '匹配状态'];
  const masterHeaders = [...masterFront, ...leftAgg.headers, ...rightAgg.headers];
  const masterZones: TableColumnZones = {
    sysCount: masterFront.length,
    aCount: leftAgg.headers.length,
    bCount: rightAgg.headers.length,
  };

  const intCols = new Set([...leftAgg.intCols, ...rightAgg.intCols]);
  const floatCols = new Set([...leftAgg.floatCols, ...rightAgg.floatCols]);

  interface MasterObj {
    key: string;
    status: string;
    inRet: string;
    record: Record<string, CellValue>;
  }

  const masterObjs: MasterObj[] = [];
  let bothMatched = 0;
  let onlyLeft = 0;
  let onlyRight = 0;
  let multiLeft = 0;
  let multiRight = 0;

  for (const key of allKeys) {
    const lRec = leftAgg.byKey.get(key);
    const rRec = rightAgg.byKey.get(key);
    const status = lRec && rRec ? '两表均命中' : lRec ? labelOnlyA : labelOnlyB;
    if (lRec && rRec) bothMatched++;
    else if (lRec) onlyLeft++;
    else onlyRight++;

    const inRet = retKeySet.has(key) ? '是' : '否';
    const record: Record<string, CellValue> = {
      [unifiedKeyCol]: key,
      '分组/店铺': shop,
      匹配状态: status,
      ...(hasTableC ? { 是否在比对表: inRet } : {}),
    };
    for (const h of leftAgg.headers) {
      const val = lRec ? lRec[h] : intCols.has(h) ? 0 : floatCols.has(h) ? 0 : '';
      record[h] = val ?? (intCols.has(h) || floatCols.has(h) ? 0 : '');
    }
    for (const h of rightAgg.headers) {
      const val = rRec ? rRec[h] : intCols.has(h) ? 0 : floatCols.has(h) ? 0 : '';
      record[h] = val ?? (intCols.has(h) || floatCols.has(h) ? 0 : '');
    }

    if (Number(record[leftCountCol] ?? 0) > 1) multiLeft++;
    if (Number(record[rightCountCol] ?? 0) > 1) multiRight++;
    masterObjs.push({ key, status, inRet, record });
  }

  masterObjs.sort((a, b) => {
    const ra = statusRank[a.status] ?? 9;
    const rb = statusRank[b.status] ?? 9;
    if (ra !== rb) return ra - rb;
    if (hasTableC && a.inRet !== b.inRet) return a.inRet === '是' ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  const masterByKey = new Map<string, Record<string, CellValue>>();
  const masterRows: CellValue[][] = masterObjs.map((obj) => {
    masterByKey.set(obj.key, obj.record);
    return masterHeaders.map((h) => obj.record[h] ?? '');
  });

  // 2. Detail table (SQL NULL != NULL)
  const leftValid = leftPrep.rows.filter((r) => r.__valid_key__);
  const leftNull = leftPrep.rows.filter((r) => !r.__valid_key__);
  const rightValid = rightPrep.rows.filter((r) => r.__valid_key__);
  const rightNull = rightPrep.rows.filter((r) => !r.__valid_key__);

  const lByKey = new Map<string, PreparedRow[]>();
  for (const r of leftValid) {
    let arr = lByKey.get(r.__merge_key__);
    if (!arr) {
      arr = [];
      lByKey.set(r.__merge_key__, arr);
    }
    arr.push(r);
  }
  const rByKey = new Map<string, PreparedRow[]>();
  for (const r of rightValid) {
    let arr = rByKey.get(r.__merge_key__);
    if (!arr) {
      arr = [];
      rByKey.set(r.__merge_key__, arr);
    }
    arr.push(r);
  }

  const m2mKeys = new Set<string>();
  for (const [k, lArr] of lByKey.entries()) {
    const rArr = rByKey.get(k);
    if (lArr.length > 1 && rArr && rArr.length > 1) m2mKeys.add(k);
  }

  const detailFront = [
    unifiedKeyCol,
    '分组/店铺',
    '匹配状态',
    ...(hasTableC ? ['是否在比对表'] : []),
    '是否多对多展开',
    '是否合单(表A)',
    '合单键数(表A)',
  ];
  const detailHeaders = [
    ...detailFront,
    ...leftSpecs.map((s) => s.final),
    ...rightSpecs.map((s) => s.final),
  ];
  const detailZones: TableColumnZones = {
    sysCount: detailFront.length,
    aCount: leftSpecs.length,
    bCount: rightSpecs.length,
  };

  interface DetailItem {
    rank: number;
    inRet: string;
    key: string;
    row: CellValue[];
  }
  const detailItems: DetailItem[] = [];

  const pushDetail = (
    key: string,
    status: string,
    rank: number,
    lRow: PreparedRow | null,
    rRow: PreparedRow | null,
  ) => {
    const inRet = key && retKeySet.has(key) ? '是' : '否';
    const m2m = key && m2mKeys.has(key) ? '是（汇总金额请看主表）' : '否';
    const isComb = lRow ? lRow.__is_combined__ : '';
    const splitCnt = lRow ? lRow.__key_split_cnt__ : 0;
    const vals: CellValue[] = [
      key,
      shop,
      status,
      ...(hasTableC ? [inRet] : []),
      m2m,
      isComb,
      splitCnt,
      ...leftSpecs.map((s) => (lRow ? cleanStr(lRow[s.name]) : '')),
      ...rightSpecs.map((s) => (rRow ? cleanStr(rRow[s.name]) : '')),
    ];
    detailItems.push({ rank, inRet, key, row: vals });
  };

  for (const key of allKeys) {
    const lArr = lByKey.get(key) ?? [];
    const rArr = rByKey.get(key) ?? [];
    if (lArr.length > 0 && rArr.length > 0) {
      for (const lr of lArr) {
        for (const rr of rArr) {
          pushDetail(key, '两表均命中', 0, lr, rr);
        }
      }
    } else if (lArr.length > 0) {
      for (const lr of lArr) {
        pushDetail(key, labelOnlyA, 1, lr, null);
      }
    } else if (rArr.length > 0) {
      for (const rr of rArr) {
        pushDetail(key, labelOnlyB, 2, null, rr);
      }
    }
  }

  if (joinType === 'outer' || joinType === 'left') {
    for (const lr of leftNull) {
      pushDetail('', `${labelOnlyA}(空单号)`, 3, lr, null);
    }
  }
  if (joinType === 'outer' || joinType === 'right') {
    for (const rr of rightNull) {
      pushDetail('', `${labelOnlyB}(空单号)`, 4, null, rr);
    }
  }

  detailItems.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (hasTableC && a.inRet !== b.inRet) return a.inRet === '是' ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  const detailRows = detailItems.map((d) => d.row);

  // 3. Reconcile Table C (only when Table C exists)
  const asMetaMap = computeInternalAsMeta(rightPrep.rows);
  const validRet = retPrep.rows.filter((r) => r.__valid_key__);

  const retColSpecs: Array<{ name: string; outName: string }> = [];
  const usedRetNames = new Set<string>([
    unifiedKeyCol,
    '分组/店铺',
    '比对结论',
    '匹配状态',
    '比对表_是否合单',
    '比对表_合单键数',
  ]);
  for (const s of retSpecsRaw) {
    if (retCols.includes(s.name)) {
      const outName = s.out.startsWith('比对表_') ? s.out : `比对表_${s.out}`;
      if (!usedRetNames.has(outName) && outName !== unifiedKeyCol) {
        usedRetNames.add(outName);
        retColSpecs.push({ name: s.name, outName });
      }
    }
  }

  const masterLeftSet = new Set(leftAgg.headers);
  const masterRightSet = new Set(rightAgg.headers);
  const masterExtraLeft = masterHeaders.filter(
    (h) => !usedRetNames.has(h) && h !== '是否在比对表' && masterLeftSet.has(h),
  );
  const masterExtraRight = masterHeaders.filter(
    (h) => !usedRetNames.has(h) && h !== '是否在比对表' && masterRightSet.has(h),
  );

  const returnFront = [
    unifiedKeyCol,
    '分组/店铺',
    '比对结论',
    '匹配状态',
    '比对表_是否合单',
    '比对表_合单键数',
  ];
  const returnHeaders = [
    ...returnFront,
    ...retColSpecs.map((c) => c.outName),
    ...masterExtraLeft,
    ...masterExtraRight,
  ];
  const returnZones: TableColumnZones = {
    sysCount: returnFront.length,
    cCount: retColSpecs.length,
    aCount: masterExtraLeft.length,
    bCount: masterExtraRight.length,
  };

  const wbHasAs = new Map<string, boolean>();
  for (const r of validRet) {
    const wb = cleanStr(r['运单号']);
    if (!wb) continue;
    const meta = asMetaMap.get(r.__merge_key__);
    if (meta && meta.asCnt > 0) wbHasAs.set(wb, true);
  }

  const priorityMap: Record<string, number> = {
    '异常：比对表独有（合并表无记录）': 0,
    '异常：已退回但无售后（合单部分漏售后）': 1,
    '异常：已退回但无售后记录': 2,
    '关注：已退回但售后已关闭/拒绝': 3,
    '关注：已退回但售后进行中': 4,
    '正常：已退回且换货成功': 5,
    '正常：已退回且已退款成功': 6,
  };

  interface ReturnItem {
    prio: number;
    key: string;
    conclusion: string;
    row: CellValue[];
  }
  const returnItems: ReturnItem[] = [];
  const conclusionCounts: Record<string, number> = {};
  const seenRefundKeys = new Set<string>();
  let retRefundedGoodsAmount = 0;
  const retUniqueKeysSet = new Set<string>();

  for (const r of validRet) {
    const key = r.__merge_key__;
    retUniqueKeysSet.add(key);
    const masterRec = masterByKey.get(key);
    const meta = asMetaMap.get(key);
    const wb = cleanStr(r['运单号']);

    let conclusion = '';
    if (!masterRec) {
      conclusion = '异常：比对表独有（合并表无记录）';
    } else if (!meta || meta.asCnt === 0) {
      if (r.__is_combined__ === '是' && wb && wbHasAs.get(wb)) {
        conclusion = '异常：已退回但无售后（合单部分漏售后）';
      } else {
        conclusion = '异常：已退回但无售后记录';
      }
    } else if (meta.hasRefunded) {
      conclusion = '正常：已退回且已退款成功';
    } else if (meta.hasInProgress) {
      conclusion = '关注：已退回但售后进行中';
    } else if (meta.hasExchangeOk) {
      conclusion = '正常：已退回且换货成功';
    } else {
      conclusion = '关注：已退回但售后已关闭/拒绝';
    }

    conclusionCounts[conclusion] = (conclusionCounts[conclusion] ?? 0) + 1;
    if (!seenRefundKeys.has(key)) {
      seenRefundKeys.add(key);
      retRefundedGoodsAmount += meta?.refundedGoodsAmt ?? 0;
    }

    const rowVals: CellValue[] = [
      key,
      shop,
      conclusion,
      masterRec ? masterRec['匹配状态'] : '',
      r.__is_combined__,
      r.__key_split_cnt__,
      ...retColSpecs.map((c) => cleanStr(r[c.name])),
      ...masterExtraLeft.map((h) => (masterRec ? masterRec[h] ?? '' : '')),
      ...masterExtraRight.map((h) => (masterRec ? masterRec[h] ?? '' : '')),
    ];
    returnItems.push({
      prio: priorityMap[conclusion] ?? 9,
      key,
      conclusion,
      row: rowVals,
    });
  }

  returnItems.sort((a, b) => {
    if (a.prio !== b.prio) return a.prio - b.prio;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  const returnRows = returnItems.map((i) => i.row);
  const anomalyHeaders = [...returnHeaders];
  const anomalyRows: CellValue[][] = returnItems
    .filter((i) => !i.conclusion.startsWith('正常：'))
    .map((i) => i.row);

  let reverseCount = 0;
  if (hasTableC) {
    const reverseSeen = new Set<string>();
    for (const lr of leftPrep.rows) {
      if (!lr.__valid_key__) continue;
      const statusText = cleanStr(lr['包裹状态']);
      if (!statusText.includes('已退回')) continue;
      if (retKeySet.has(lr.__merge_key__) || reverseSeen.has(lr.__merge_key__)) continue;
      reverseSeen.add(lr.__merge_key__);
      const mRec = masterByKey.get(lr.__merge_key__);
      if (!mRec) continue;
      reverseCount++;
      const revRow: CellValue[] = [
        lr.__merge_key__,
        shop,
        '反向差异：表A状态已退回，但不在比对表',
        mRec['匹配状态'] ?? '',
        '',
        '',
        ...retColSpecs.map(() => ''),
        ...masterExtraLeft.map((h) => mRec[h] ?? ''),
        ...masterExtraRight.map((h) => mRec[h] ?? ''),
      ];
      anomalyRows.push(revRow);
    }
  }

  const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const mergeRangeDesc: Record<JoinType, string> = {
    outer: '保留两张表全部数据',
    left: `以${leftShort}为准`,
    right: `以${rightShort}为准`,
    inner: '仅保留两表均命中',
  };

  const mergeOnlySummaryRows: CellValue[][] = [
    ['基础信息', '分组/店铺', shop, ''],
    ['基础信息', '生成时间', nowStr, ''],
    ['合并配置', '合并范围', mergeRangeDesc[joinType], `统一对齐列：${unifiedKeyCol}`],
    [
      '合并配置',
      `${leftShort} 对齐列 / 保留列`,
      `${normalizeKeySpec(m.left_key).join('+')} / 保留 ${leftSpecs.length} 列`,
      `原始 ${leftPrep.stats.raw_rows} 行 -> 拆单 ${leftPrep.stats.after_explode_rows} 行（有效单号 ${leftPrep.stats.unique_valid_keys} 个）`,
    ],
    [
      '合并配置',
      `${rightShort} 对齐列 / 保留列`,
      `${normalizeKeySpec(m.right_key).join('+')} / 保留 ${rightSpecs.length} 列`,
      `原始 ${rightPrep.stats.raw_rows} 行 -> 拆单 ${rightPrep.stats.after_explode_rows} 行（有效单号 ${rightPrep.stats.unique_valid_keys} 个）`,
    ],
    [
      '合并统计',
      '主表总唯一单号数',
      masterObjs.length,
      `两表均命中 ${bothMatched} | ${labelOnlyA} ${onlyLeft} | ${labelOnlyB} ${onlyRight}`,
    ],
    [
      '合并统计',
      '一单多条记录 / 多对多',
      `${multiLeft} / ${multiRight} / ${m2mKeys.size}`,
      `明细表共 ${detailRows.length} 行`,
    ],
  ];

  const summaryRows: CellValue[][] = [
    ...mergeOnlySummaryRows,
    [
      '第3表比对',
      '比对记录数 / 唯一单号数',
      `${returnRows.length} / ${retUniqueKeysSet.size}`,
      `需人工跟进异常/关注 ${anomalyRows.length} 条，反向差异 ${reverseCount} 条`,
    ],
    [
      '第3表比对',
      '退款成功商品金额合计（元）',
      Math.round(retRefundedGoodsAmount * 100) / 100,
      '按唯一对齐单号去重统计',
    ],
  ];

  for (const [conc, cnt] of Object.entries(conclusionCounts)) {
    summaryRows.push(['比对结论分布', conc, cnt, '']);
  }

  return {
    shop,
    hasTableC,
    masterHeaders,
    masterRows,
    masterZones,
    detailHeaders,
    detailRows,
    detailZones,
    returnHeaders,
    returnRows,
    returnZones,
    anomalyHeaders,
    anomalyRows,
    summaryRows,
    mergeOnlySummaryRows,
    stats: {
      masterTotalKeys: masterObjs.length,
      bothMatched,
      onlyLeft,
      onlyRight,
      multiLeft,
      multiRight,
      m2mKeys: m2mKeys.size,
      detailTotalRows: detailRows.length,
      retRows: returnRows.length,
      retUniqueKeys: retUniqueKeysSet.size,
      anomalyTotal: anomalyRows.length,
      reverseOnlyIn2in1Ret: reverseCount,
      retRefundedGoodsAmount: Math.round(retRefundedGoodsAmount * 100) / 100,
      conclusionCounts,
    },
  };
}

function makeZoneStyleMeta(
  zones: TableColumnZones,
  labels: TableDisplayLabels,
): {
  headerFills: string[];
  headerFontColors: string[];
  groupBanners: GroupBannerSpec[];
  boundaryCols: BoundaryColSpec[];
} {
  const headerFills: string[] = [];
  const headerFontColors: string[] = [];
  const groupBanners: GroupBannerSpec[] = [];
  const boundaryCols: BoundaryColSpec[] = [];

  let cursor = 0;

  if (zones.sysCount > 0) {
    groupBanners.push({
      label: '系统核对区',
      startCol: cursor,
      endCol: cursor + zones.sysCount - 1,
      fillArgb: 'FF334155',
    });
    for (let i = 0; i < zones.sysCount; i++) {
      headerFills.push('FFE2E8F0');
      headerFontColors.push('FF0F172A');
    }
    cursor += zones.sysCount;
  }

  if ((zones.cCount ?? 0) > 0) {
    const cLen = zones.cCount!;
    boundaryCols.push({ colIndex: cursor, colorArgb: 'FF6D28D9' });
    groupBanners.push({
      label: labels.C || '表 C',
      startCol: cursor,
      endCol: cursor + cLen - 1,
      fillArgb: 'FF6D28D9',
    });
    for (let i = 0; i < cLen; i++) {
      headerFills.push('FFEDE9FE');
      headerFontColors.push('FF4C1D95');
    }
    cursor += cLen;
  }

  if (zones.aCount > 0) {
    boundaryCols.push({ colIndex: cursor, colorArgb: 'FF1D4ED8' });
    groupBanners.push({
      label: labels.A || '表 A',
      startCol: cursor,
      endCol: cursor + zones.aCount - 1,
      fillArgb: 'FF1D4ED8',
    });
    for (let i = 0; i < zones.aCount; i++) {
      headerFills.push('FFDBEAFE');
      headerFontColors.push('FF1E3A8A');
    }
    cursor += zones.aCount;
  }

  if (zones.bCount > 0) {
    boundaryCols.push({ colIndex: cursor, colorArgb: 'FFD97706' });
    groupBanners.push({
      label: labels.B || '表 B',
      startCol: cursor,
      endCol: cursor + zones.bCount - 1,
      fillArgb: 'FFB45309',
    });
    for (let i = 0; i < zones.bCount; i++) {
      headerFills.push('FFFEF3C7');
      headerFontColors.push('FF78350F');
    }
  }

  return { headerFills, headerFontColors, groupBanners, boundaryCols };
}

/**
 * Step 3 direct export: Merge-Only Excel (Table A + Table B with clear dual-color banners & boundary dividers).
 */
export function buildMergeOnlySheetSpecs(
  res: ShopTwoInOneResult,
  tableLabels: TableDisplayLabels = DEFAULT_TABLE_LABELS,
): StyledSheetSpec[] {
  const masterMeta = makeZoneStyleMeta(res.masterZones, tableLabels);
  const detailMeta = makeZoneStyleMeta(res.detailZones, tableLabels);
  return [
    {
      name: '合并汇总',
      headers: ['分类', '指标名称', '数值', '说明'],
      rows: res.mergeOnlySummaryRows,
      isLarge: false,
    },
    {
      name: '合并主表(一单一行)',
      headers: res.masterHeaders,
      rows: res.masterRows,
      isLarge: true,
      ...masterMeta,
    },
    {
      name: '合并明细表',
      headers: res.detailHeaders,
      rows: res.detailRows,
      isLarge: true,
      ...detailMeta,
    },
  ];
}

/**
 * Step 4 full export: 5-sheet report including Table C comparison with color-coded table partitions.
 */
export function buildTwoInOneSheetSpecs(
  res: ShopTwoInOneResult,
  sheetsFlag: LogisticsConfig['merge']['output_sheets'],
  tableLabels: TableDisplayLabels = DEFAULT_TABLE_LABELS,
): StyledSheetSpec[] {
  const masterMeta = makeZoneStyleMeta(res.masterZones, tableLabels);
  const detailMeta = makeZoneStyleMeta(res.detailZones, tableLabels);
  const returnMeta = makeZoneStyleMeta(res.returnZones, tableLabels);

  const specs: StyledSheetSpec[] = [];
  if (sheetsFlag.summary) {
    specs.push({
      name: SHEET_SUMMARY,
      headers: ['分类', '指标名称', '数值', '说明'],
      rows: res.summaryRows,
      isLarge: false,
    });
  }
  if (sheetsFlag.return_anomaly) {
    specs.push({
      name: SHEET_ANOMALY,
      headers: res.anomalyHeaders,
      rows: res.anomalyRows,
      highlightConclusionCol: true,
      isLarge: false,
      ...returnMeta,
    });
  }
  if (sheetsFlag.return_compare) {
    specs.push({
      name: SHEET_RETURN,
      headers: res.returnHeaders,
      rows: res.returnRows,
      highlightConclusionCol: true,
      isLarge: false,
      ...returnMeta,
    });
  }
  if (sheetsFlag.merged_master_1row_per_key) {
    specs.push({
      name: SHEET_MASTER,
      headers: res.masterHeaders,
      rows: res.masterRows,
      isLarge: true,
      ...masterMeta,
    });
  }
  if (sheetsFlag.merged_detail) {
    specs.push({
      name: SHEET_DETAIL,
      headers: res.detailHeaders,
      rows: res.detailRows,
      isLarge: true,
      ...detailMeta,
    });
  }
  return specs;
}
