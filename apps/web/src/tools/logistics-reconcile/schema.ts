import { cleanStr } from '../../platform/excel/excelIo';

export type TableRoleName = '包裹中心导出' | '售后单' | '退回表';
export type JoinType = 'outer' | 'left' | 'right' | 'inner';
export type AggType =
  | 'join'
  | 'sum'
  | 'sum_refunded'
  | 'first'
  | 'last'
  | 'min'
  | 'max'
  | 'count'
  | 'nunique';

export interface TableColumnSpec {
  name: string;
  keep: boolean;
  alias: string;
  agg: AggType;
  non_empty_rate?: string;
  nunique?: number;
  sample?: string;
}

export interface TableRuleConfig {
  role: string;
  file_keyword: string;
  exclude_keyword: string;
  columns: TableColumnSpec[];
}

export interface MergeRuleConfig {
  join_type: JoinType;
  unified_key_name: string;
  left_table: TableRoleName;
  left_key: string | string[];
  left_split_delim: string;
  left_dedup_by: string[];
  right_table: TableRoleName;
  right_key: string | string[];
  right_split_delim: string;
  right_dedup_by: string[];
  compare_table: TableRoleName;
  compare_key: string | string[];
  compare_split_delim: string;
  compare_dedup_by: string[];
  null_key_values: string[];
  output_sheets: {
    summary: boolean;
    return_anomaly: boolean;
    return_compare: boolean;
    merged_master_1row_per_key: boolean;
    merged_detail: boolean;
  };
}

export interface LogisticsConfig {
  schemaVersion: 2;
  shop_aliases: Record<string, string[]>;
  merge: MergeRuleConfig;
  tables: Record<TableRoleName, TableRuleConfig>;
}

export const TABLE_A: TableRoleName = '包裹中心导出';
export const TABLE_B: TableRoleName = '售后单';
export const TABLE_C: TableRoleName = '退回表';

export const NULL_PLACEHOLDERS_DEFAULT = ['', '-', 'nan', 'None', 'null', 'NULL'];

export const DEFAULT_SHOP_ALIASES: Record<string, string[]> = {
  示范店A: ['示范店A', '示范A'],
  示范店B: ['示范店B', '示范B'],
};

export function createDefaultLogisticsConfig(): LogisticsConfig {
  return {
    schemaVersion: 2,
    shop_aliases: structuredClone(DEFAULT_SHOP_ALIASES),
    merge: {
      join_type: 'outer',
      unified_key_name: '订单号',
      left_table: TABLE_A,
      left_key: '订单编号',
      left_split_delim: ',',
      left_dedup_by: ['运单号', '订单编号', '发货时间'],
      right_table: TABLE_B,
      right_key: '订单号',
      right_split_delim: '',
      right_dedup_by: ['售后单号'],
      compare_table: TABLE_C,
      compare_key: '订单编号',
      compare_split_delim: ',',
      compare_dedup_by: ['运单号', '订单编号', '发货时间'],
      null_key_values: [...NULL_PLACEHOLDERS_DEFAULT],
      output_sheets: {
        summary: true,
        return_anomaly: true,
        return_compare: true,
        merged_master_1row_per_key: true,
        merged_detail: true,
      },
    },
    tables: {
      包裹中心导出: {
        role: 'A表（左表，参与 2合1 合并）',
        file_keyword: '包裹',
        exclude_keyword: '退回',
        columns: [],
      },
      售后单: {
        role: 'B表（右表，参与 2合1 合并）',
        file_keyword: '售后',
        exclude_keyword: '',
        columns: [],
      },
      退回表: {
        role: 'C表（与 2合1 结果做比对的退回表）',
        file_keyword: '退回',
        exclude_keyword: '',
        columns: [],
      },
    },
  };
}

const VALID_AGGS = new Set<AggType>([
  'join',
  'sum',
  'sum_refunded',
  'first',
  'last',
  'min',
  'max',
  'count',
  'nunique',
]);

function normalizeAgg(val: unknown): AggType {
  const s = cleanStr(val) as AggType;
  return VALID_AGGS.has(s) ? s : 'join';
}

/**
 * Migrate both v1 Python merge_config.json (without schemaVersion) and v2 configs.
 */
export function migrateLogisticsConfig(raw: unknown): LogisticsConfig {
  const base = createDefaultLogisticsConfig();
  if (!raw || typeof raw !== 'object') return base;

  const obj = raw as Record<string, unknown>;
  const payload =
    obj.schemaVersion === 2 && obj.data && typeof obj.data === 'object'
      ? (obj.data as Record<string, unknown>)
      : obj;

  if (payload.shop_aliases && typeof payload.shop_aliases === 'object') {
    const aliases: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(payload.shop_aliases as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        aliases[k] = v.map((item) => cleanStr(item)).filter(Boolean);
      }
    }
    if (Object.keys(aliases).length > 0) {
      base.shop_aliases = aliases;
    }
  }

  if (payload.merge && typeof payload.merge === 'object') {
    const m = payload.merge as Record<string, unknown>;
    const jt = cleanStr(m.join_type).toLowerCase();
    if (jt === 'outer' || jt === 'left' || jt === 'right' || jt === 'inner') {
      base.merge.join_type = jt;
    }
    if (cleanStr(m.unified_key_name)) {
      base.merge.unified_key_name = cleanStr(m.unified_key_name);
    }
    for (const keyField of ['left_key', 'right_key', 'compare_key'] as const) {
      const v = m[keyField];
      if (typeof v === 'string' && cleanStr(v)) {
        base.merge[keyField] = cleanStr(v);
      } else if (Array.isArray(v)) {
        const list = v.map((x) => cleanStr(x)).filter(Boolean);
        if (list.length > 0) base.merge[keyField] = list;
      }
    }
    for (const delimField of [
      'left_split_delim',
      'right_split_delim',
      'compare_split_delim',
    ] as const) {
      if (typeof m[delimField] === 'string') {
        base.merge[delimField] = m[delimField] as string;
      }
    }
    for (const dedupField of [
      'left_dedup_by',
      'right_dedup_by',
      'compare_dedup_by',
    ] as const) {
      if (Array.isArray(m[dedupField])) {
        base.merge[dedupField] = (m[dedupField] as unknown[]).map(cleanStr).filter(Boolean);
      }
    }
    if (Array.isArray(m.null_key_values)) {
      base.merge.null_key_values = (m.null_key_values as unknown[]).map((x) =>
        x === null || x === undefined ? '' : String(x),
      );
    }
    if (m.output_sheets && typeof m.output_sheets === 'object') {
      const os = m.output_sheets as Record<string, unknown>;
      for (const k of Object.keys(base.merge.output_sheets) as Array<
        keyof MergeRuleConfig['output_sheets']
      >) {
        if (typeof os[k] === 'boolean') {
          base.merge.output_sheets[k] = os[k] as boolean;
        }
      }
    }
  }

  if (payload.tables && typeof payload.tables === 'object') {
    const tables = payload.tables as Record<string, unknown>;
    for (const tname of [TABLE_A, TABLE_B, TABLE_C]) {
      const t = tables[tname];
      if (!t || typeof t !== 'object') continue;
      const tObj = t as Record<string, unknown>;
      if (typeof tObj.file_keyword === 'string') {
        base.tables[tname].file_keyword = tObj.file_keyword;
      }
      if (typeof tObj.exclude_keyword === 'string') {
        base.tables[tname].exclude_keyword = tObj.exclude_keyword;
      }
      if (Array.isArray(tObj.columns)) {
        base.tables[tname].columns = tObj.columns
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .map((c) => ({
            name: cleanStr(c.name),
            keep: c.keep !== false,
            alias: cleanStr(c.alias),
            agg: normalizeAgg(c.agg),
            non_empty_rate: cleanStr(c.non_empty_rate) || undefined,
            nunique: typeof c.nunique === 'number' ? c.nunique : undefined,
            sample: cleanStr(c.sample) || undefined,
          }))
          .filter((c) => c.name !== '');
      }
    }
  }

  return base;
}

export function exportCompatibleMergeJson(config: LogisticsConfig): string {
  return JSON.stringify(config, null, 2);
}
