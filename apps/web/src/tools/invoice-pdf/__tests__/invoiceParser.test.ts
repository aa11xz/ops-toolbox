import { describe, expect, it } from 'vitest';
import { CandidateCollector, resolveCandidates } from '../core/fieldCandidates';
import { FIELD_ORDER } from '../core/fieldDefinitions';
import { allocateUniqueExcelFilename } from '../core/filenameUtils';
import { parseTextList } from '../core/invoiceParser';

describe('Invoice PDF Key-Value & Spatial Parser (1:1 Python Port)', () => {
  it('prefers explicit template_anchor over template_fallback', () => {
    const candidates = new CandidateCollector();
    candidates.add('价税合计', '5.5', 'template_fallback');
    candidates.add('价税合计', '25000.00', 'template_anchor');
    const result = resolveCandidates(candidates.all(), FIELD_ORDER);
    expect(result['价税合计']).toBe('25000.00');
  });

  it('parses field and value on different lines', () => {
    const result = parseTextList([
      '电子发票（普通发票）',
      '发票号码：',
      '26372000003960231271',
      '开票日期：',
      '2026年08月12日',
    ]);
    expect(result['发票号码']).toBe('26372000003960231271');
    expect(result['开票日期']).toBe('2026年08月12日');
  });

  it('parses field and value on the same line', () => {
    const result = parseTextList(['名称：测试示范公司', '金额：66534.65']);
    expect(result['名称']).toBe('测试示范公司');
    expect(result['金额']).toBe('66534.65');
  });

  it('handles invoice template fallback', () => {
    const result = parseTextList([
      '电子发票（普通发票）',
      '发票号码：',
      '26372000003960231271',
      '开票日期：',
      '2026年08月12日',
      '购买方名称：购买示范公司',
      '销售方名称：销售示范公司',
      '金额：66534.65',
      '税额：665.35',
      '价税合计：67200.00',
    ]);
    expect(result['购买方名称']).toBe('购买示范公司');
    expect(result['销售方名称']).toBe('销售示范公司');
    expect(result['价税合计']).toBe('67200.00');
  });

  it('does not confuse lowercase total with calculation value', () => {
    const result = parseTextList([
      '价税合计（大写）',
      '（小写）',
      '¥25000.00',
      '5.5449093296427',
      '4464',
    ]);
    expect(result['价税合计']).toBe('25000.00');
  });

  it('uses lowercase total on the same line', () => {
    const result = parseTextList([
      '价税合计（大写） 壹拾捌圆叁角整 （小写）￥18.30',
      '金额：18.12',
      '税额：0.18',
    ]);
    expect(result['价税合计']).toBe('18.30');
  });

  it('accepts cid currency placeholder in lowercase total', () => {
    const result = parseTextList([
      '价税合计（大写）',
      '肆拾壹圆陆角整 (小写）(cid:0)41.60',
      '合计 ￥41.19 ￥0.41',
    ]);
    expect(result['价税合计']).toBe('41.60');
  });

  it('keeps spatial side for single credit code', () => {
    const result = parseTextList([
      { text: '购买方信息', bbox: [10, 10, 100, 20] },
      { text: '销售方信息', bbox: [300, 10, 390, 20] },
      {
        text: '统一社会信用代码/纳税人识别号：91370000MA0000001X',
        bbox: [320, 30, 600, 40],
      },
    ]);
    expect(result['购买方统一社会信用代码']).toBeUndefined();
    expect(result['销售方统一社会信用代码']).toBe('91370000MA0000001X');
  });

  it('prioritizes currency total over extra numeric values', () => {
    const result = parseTextList([
      '金额',
      '税额',
      '价税合计（大写）',
      '（小写）',
      '¥24752.48',
      '¥247.52',
      '贰万伍仟圆整',
      '¥25000.00',
      '5.5449093296427',
      '4464',
    ]);
    expect(result['金额']).toBe('24752.48');
    expect(result['税额']).toBe('247.52');
    expect(result['价税合计']).toBe('25000.00');
  });

  it('extracts extended invoice fields via coordinate table column bounds', () => {
    const items = [
      { text: '项目名称', bbox: [45, 151, 81, 160] as [number, number, number, number] },
      { text: '单 位', bbox: [190, 151, 217, 160] as [number, number, number, number] },
      { text: '数 量', bbox: [263, 151, 291, 160] as [number, number, number, number] },
      { text: '单 价', bbox: [334, 151, 362, 160] as [number, number, number, number] },
      { text: '金 额', bbox: [406, 151, 434, 160] as [number, number, number, number] },
      { text: '税率/征收率', bbox: [446, 151, 496, 160] as [number, number, number, number] },
      { text: '税 额', bbox: [551, 151, 582, 160] as [number, number, number, number] },
      { text: '*纺织产品*布匹', bbox: [12, 160, 76, 169] as [number, number, number, number] },
      { text: '米', bbox: [198, 160, 207, 170] as [number, number, number, number] },
      { text: '4464', bbox: [272, 160, 291, 170] as [number, number, number, number] },
      { text: '5.5449093296427', bbox: [294, 160, 361, 170] as [number, number, number, number] },
      { text: '24752.48', bbox: [398, 160, 434, 170] as [number, number, number, number] },
      { text: '1%', bbox: [467, 160, 476, 170] as [number, number, number, number] },
      { text: '247.52', bbox: [555, 160, 583, 170] as [number, number, number, number] },
    ];
    const result = parseTextList(items);
    expect(result['单位']).toBe('米');
    expect(result['数量']).toBe('4464');
    expect(result['单价']).toBe('5.5449093296427');
    expect(result['金额']).toBe('24752.48');
    expect(result['税率/征收率']).toBe('1%');
    expect(result['税额']).toBe('247.52');
  });

  it('allocates safe deduplicated Excel filenames per seller', () => {
    const used = new Set<string>();
    expect(allocateUniqueExcelFilename('星河:纺织/示范', 'a.pdf', used)).toBe('星河_纺织_示范.xlsx');
    expect(allocateUniqueExcelFilename('星河:纺织/示范', 'b.pdf', used)).toBe('星河_纺织_示范_2.xlsx');
  });
});
