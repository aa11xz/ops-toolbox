import { describe, expect, it } from 'vitest';
import {
  keyOf,
  readWorkbookSheets,
  writeStyledWorkbook,
  type ParsedWorkbook,
} from '../../../platform/excel/excelIo';
import {
  createDefaultLogisticsConfig,
  migrateLogisticsConfig,
  sanitizeConfigForStorage,
  TABLE_A,
  TABLE_B,
  TABLE_C,
} from '../schema';
import { detectSimilarGroups, inspectTotalCandidates } from '../core/scanner';
import {
  buildMergeOnlySheetSpecs,
  runTwoInOneForShop,
} from '../core/twoInOneEngine';
import {
  MERGED_SHEET,
  runFixedBaseAppend,
  runFixedBaseInitial,
} from '../core/fixedBaseAppendEngine';

describe('Logistics Reconcile Mode 1 (A1 Engine)', () => {
  it('handles split combined orders, SQL NULL != NULL, sum_refunded, hidden column metadata, and reverse anomalies', () => {
    const cfg = createDefaultLogisticsConfig();
    cfg.tables[TABLE_A].columns = [
      { name: '运单号', keep: true, alias: '', agg: 'join' },
      { name: '订单编号', keep: true, alias: '', agg: 'join' },
      { name: '包裹状态', keep: true, alias: '', agg: 'join' },
    ];
    cfg.tables[TABLE_B].columns = [
      { name: '售后单号', keep: true, alias: '', agg: 'join' },
      { name: '订单号', keep: true, alias: '', agg: 'join' },
      { name: '退商品金额（元）', keep: true, alias: '', agg: 'sum_refunded' },
      // Hide 售后状态 intentionally to prove internal metadata still classifies accurately
      { name: '售后状态', keep: false, alias: '', agg: 'join' },
    ];
    cfg.tables[TABLE_C].columns = [
      { name: '运单号', keep: true, alias: '', agg: 'join' },
      { name: '订单编号', keep: true, alias: '', agg: 'join' },
    ];

    const leftRaw = [
      // Combined order split by comma
      { 运单号: '79000000001001', 订单编号: '6900000000000001001,6900000000000001002', 发货时间: '2026-11-01', 包裹状态: '已退回' },
      // Null key must NOT match B's null key
      { 运单号: '79000000001002', 订单编号: '-', 发货时间: '2026-11-01', 包裹状态: '已签收' },
      // Reverse anomaly: A says 已退回, not in C
      { 运单号: '79000000001003', 订单编号: '6900000000000001003', 发货时间: '2026-11-01', 包裹状态: '包裹已退回' },
    ];
    const rightRaw = [
      { 售后单号: 'AS01', 订单号: '6900000000000001001', '退商品金额（元）': '100.00', 售后状态: '同意退款，退款成功', 商家退款时间: '2026-11-02' },
      { 售后单号: 'AS02', 订单号: '6900000000000001001', '退商品金额（元）': '50.00', 售后状态: '售后关闭', 商家退款时间: '' },
      { 售后单号: 'AS03', 订单号: '', '退商品金额（元）': '20.00', 售后状态: '同意退款，退款成功', 商家退款时间: '2026-11-02' },
    ];
    const retRaw = [
      { 运单号: '79000000001001', 订单编号: '6900000000000001001,6900000000000001002', 发货时间: '2026-11-01' },
    ];

    const res = runTwoInOneForShop(
      '示范店A',
      leftRaw,
      ['运单号', '订单编号', '发货时间', '包裹状态'],
      rightRaw,
      ['售后单号', '订单号', '退商品金额（元）', '售后状态', '商家退款时间'],
      retRaw,
      ['运单号', '订单编号', '发货时间'],
      cfg,
    );

    // 1001 & 1002 & 1003 = 3 master keys (null key '-' excluded from master)
    expect(res.stats.masterTotalKeys).toBe(3);
    // Detail keeps 1001 x2 (AS01 + AS02), 1002 (only A), 1003 (only A), plus 2 null-key rows isolated = 6
    expect(res.stats.detailTotalRows).toBe(6);
    // sum_refunded counts only AS01 (100.00), ignoring AS02 (closed)
    expect(res.stats.retRefundedGoodsAmount).toBe(100);
    // 1001 is 正常:已退款成功; 1002 is 异常:合单部分漏售后; 1003 is 反向差异
    expect(res.stats.conclusionCounts['正常：已退回且已退款成功']).toBe(1);
    expect(res.stats.conclusionCounts['异常：已退回但无售后（合单部分漏售后）']).toBe(1);
    expect(res.stats.reverseOnlyIn2in1Ret).toBe(1);
    expect(res.stats.anomalyTotal).toBe(2);
  });

  it('supports Step 3 merge-only without Table C and writes dual-color 2-row banner Excel', async () => {
    const cfg = createDefaultLogisticsConfig();
    cfg.tableLabels = { A: '订单表', B: '结算表', C: '核对表' };
    const leftRaw = [{ 运单号: '79000000001001', 订单编号: '6900000000000001001' }];
    const rightRaw = [{ 售后单号: 'AS01', 订单号: '6900000000000001001', '退商品金额（元）': '88.00' }];

    const res = runTwoInOneForShop(
      '默认分组',
      leftRaw,
      ['运单号', '订单编号'],
      rightRaw,
      ['售后单号', '订单号', '退商品金额（元）'],
      [],
      [],
      cfg,
    );

    expect(res.hasTableC).toBe(false);
    expect(res.masterZones.sysCount).toBe(3);
    expect(res.masterZones.aCount).toBe(3);
    expect(res.masterZones.bCount).toBe(4);

    const specs = buildMergeOnlySheetSpecs(res, cfg.tableLabels);
    expect(specs.map((s) => s.name)).toEqual(['合并汇总', '合并主表(一单一行)', '合并明细表']);
    expect(specs[1].groupBanners?.map((b) => b.label)).toEqual(['系统核对区', '订单表', '结算表']);
    expect(specs[1].boundaryCols?.length).toBe(2);

    const buf = await writeStyledWorkbook(specs);
    const parsedBack = readWorkbookSheets(buf);
    expect(parsedBack.sheetNames).toEqual(['合并汇总', '合并主表(一单一行)', '合并明细表']);
    const masterGrid = parsedBack.sheets['合并主表(一单一行)'];
    expect(masterGrid[0][0]).toBe('系统核对区');
    expect(masterGrid[1]).toEqual(res.masterHeaders);
    expect(masterGrid[2][0]).toBe('6900000000000001001');
  });

  it('strips sample data and shop aliases in sanitizeConfigForStorage and detects similar groups', () => {
    const cfg = createDefaultLogisticsConfig();
    cfg.shop_aliases = { 示例组: ['示例'] };
    cfg.tables[TABLE_A].columns = [
      { name: '订单编号', keep: true, alias: '', agg: 'join', non_empty_rate: '100%', nunique: 5, sample: '6900000000000001001' },
    ];
    const clean = sanitizeConfigForStorage(cfg);
    expect(clean.shop_aliases).toEqual({});
    expect(clean.tables[TABLE_A].columns[0].sample).toBeUndefined();
    expect(clean.tables[TABLE_A].columns[0].non_empty_rate).toBeUndefined();

    expect(detectSimilarGroups(['甲店', '甲店旗舰', '乙店'])).toEqual([
      { shortName: '甲店', longName: '甲店旗舰' },
    ]);
  });

  it('migrates legacy v1 merge_config.json cleanly while preserving settings', () => {
    const legacy = {
      paths: { input_dir: 'ignored', output_dir: 'ignored' },
      merge: {
        join_type: 'left',
        left_key: '运单号',
        right_key: '发货物流单号',
      },
      tables: {
        包裹中心导出: {
          columns: [{ name: '运单号', keep: true, alias: '物流单号', agg: 'first' }],
        },
      },
    };
    const migrated = migrateLogisticsConfig(legacy);
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.merge.join_type).toBe('left');
    expect(migrated.merge.left_key).toBe('运单号');
    expect(migrated.merge.right_key).toBe('发货物流单号');
    expect(migrated.tables[TABLE_A].columns[0].alias).toBe('物流单号');
    expect(migrated.tables[TABLE_A].columns[0].agg).toBe('first');
  });

  it('protects 19-digit IDs in keyOf without float rounding', () => {
    expect(keyOf('6919331424759262356.0')).toBe('6919331424759262356');
    expect(keyOf('　79202434078182 ')).toBe('79202434078182');
  });
});

describe('Logistics Reconcile Mode 2 (B4 Fixed-Base Append Engine)', () => {
  it('scores total candidates, builds initial merge, and protects existing daily values on append', () => {
    const totalWb: ParsedWorkbook = {
      sheetNames: ['拦截汇总', '单号明细主表'],
      sheets: {
        拦截汇总: [
          ['运单号', '账单日期'],
          ['79000000001001', '2026-11-01'],
        ],
        单号明细主表: [
          ['账单日期', '运单号', '结算重量', '中转费/快递费（元）'],
          ['2026-11-01', '79000000001001', '1.2', '4.5'],
          ['2026-11-01', '79000000001002', '0.8', '3.2'],
          ['2026-11-01', '79000000001003', '1.0', '4.0'],
          ['2026-11-01', '79000000001003', '1.0', '4.0'], // duplicate in total
        ],
      },
    };

    const candidates = inspectTotalCandidates(totalWb);
    expect(candidates[0].sheet).toBe('单号明细主表');

    const day1Wb: ParsedWorkbook = {
      sheetNames: ['Day1'],
      sheets: {
        Day1: [
          ['运单号', '网点'],
          ['79000000001001', '网点A'],
          ['79000000001003', '网点C'], // matches duplicate in total -> conflict!
          ['79000000009999', '网点X'], // unmatched
        ],
      },
    };

    const initial = runFixedBaseInitial(totalWb, day1Wb, 'day1.xlsx');
    expect(initial.report.metrics.totalRows).toBe(4);
    expect(initial.report.metrics.matchedOrFilled).toBe(1);
    expect(initial.report.metrics.unmatched).toBe(1);
    expect(initial.mergedRows[0]).toEqual(['2026-11-01', '79000000001001', '1.2', '4.5', '79000000001001', '网点A']);
    expect(initial.mergedRows[2][5]).toBe(''); // duplicate key not filled

    // Build mock workbook from initial result and append day2
    const baseAfterDay1: ParsedWorkbook = {
      sheetNames: [MERGED_SHEET, '未匹配数据', '汇总', '重复冲突'],
      sheets: {
        [MERGED_SHEET]: [
          initial.mergedHeaders,
          ...initial.mergedRows.map((r) => r.map((v) => String(v ?? ''))),
        ],
        未匹配数据: [initial.unmatchedHeaders, ...initial.unmatchedRows.map((r) => r.map((v) => String(v ?? '')))],
        汇总: [['批次', '来源文件', '项目', '结果', '备注'], ...initial.summaryRows.map((r) => r.map((v) => String(v ?? '')))],
        重复冲突: [['批次', '问题类型', '来源', '运单号', '总表行号', '单日表行号', '原因', '详细说明'], ...initial.issueRows.map((r) => r.map((v) => String(v ?? '')))],
      },
    };

    const day2Wb: ParsedWorkbook = {
      sheetNames: ['Day2'],
      sheets: {
        Day2: [
          ['运单号', '网点'],
          ['79000000001001', '网点覆盖尝试'], // already filled -> MUST NOT overwrite!
          ['79000000001002', '网点B'],       // empty -> MUST fill!
        ],
      },
    };

    const appended = runFixedBaseAppend(baseAfterDay1, day2Wb, 'day2.xlsx');
    expect(appended.report.metrics.matchedOrFilled).toBe(1);
    expect(appended.report.metrics.conflicts).toBe(1);
    // 1001 keeps 网点A (never overwritten!)
    expect(appended.mergedRows[0][5]).toBe('网点A');
    // 1002 receives 网点B
    expect(appended.mergedRows[1][5]).toBe('网点B');
  });
});
