import type { CandidateCollector, TextRecord } from './fieldCandidates';
import {
  CREDIT_CODE_PATTERN,
  CURRENCY_MONEY_PATTERN,
  DATE_PATTERN,
  INVOICE_NUMBER_PATTERN,
  MONEY_PATTERN,
} from './fieldDefinitions';

function cleanText(val: unknown): string {
  return String(val ?? '')
    .replace(/\s+/g, '')
    .trim();
}

function normalizeMoney(val: string): string {
  return val.replace(/[¥￥,]/g, '').trim();
}

const LOWERCASE_TOTAL_MONEY_PATTERN =
  /(?:[¥￥]|\(cid:\d+\)|cid:\d+)?\s*([-+]?\d[\d,]*\.\d{2})(?![\d.])/g;

const LAYOUT_TEXT_SET = new Set([
  '电子发票（普通发票）',
  '项目名称',
  '规格型号',
  '单位',
  '数量',
  '单价',
  '金额',
  '税率/征收率',
  '税额',
  '合计',
  '价税合计（大写）',
  '（小写）',
  '开票人',
  '购买方信息',
  '销售方信息',
]);

function isLayoutText(val: string): boolean {
  const normalized = cleanText(val).replace(/[:：]+$/, '');
  return LAYOUT_TEXT_SET.has(normalized);
}

function recordSide(
  record: TextRecord,
  pageCenterX: number | null,
): '购买方' | '销售方' | null {
  const v = cleanText(record.text);
  if (v.includes('销售方') || v.includes('销方')) return '销售方';
  if (v.includes('购买方') || v.includes('购方')) return '购买方';
  if (!record.bbox || pageCenterX === null) return null;
  const centerX = (record.bbox[0] + record.bbox[2]) / 2;
  return centerX < pageCenterX ? '购买方' : '销售方';
}

export function collectTemplateFallbackCandidates(
  records: TextRecord[],
  candidates: CandidateCollector,
): void {
  const lines = records.map((r) => r.text);
  const joined = lines.join('\n');

  const invMatch = INVOICE_NUMBER_PATTERN.exec(joined);
  if (invMatch) {
    candidates.add('发票号码', invMatch[0], 'template_fallback', 0, 0);
  }

  const dateMatch = DATE_PATTERN.exec(joined);
  if (dateMatch) {
    candidates.add('开票日期', dateMatch[0].replace(/\s+/g, ''), 'template_fallback');
  }

  const allX: number[] = [];
  for (const r of records) {
    if (r.bbox) {
      allX.push(r.bbox[0], r.bbox[2]);
    }
  }
  const pageCenterX =
    allX.length > 0 ? (Math.min(...allX) + Math.max(...allX)) / 2 : null;

  const creditCandidates: Array<{
    code: string;
    side: '购买方' | '销售方' | null;
    index: number;
  }> = [];

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const upper = r.text.toUpperCase();
    const globalPat = new RegExp(CREDIT_CODE_PATTERN.source, 'g');
    let m: RegExpExecArray | null;
    while ((m = globalPat.exec(upper)) !== null) {
      creditCandidates.push({
        code: m[0],
        side: recordSide(r, pageCenterX),
        index: i,
      });
    }
  }

  const assignedSides = new Set<string>();
  const unassigned: Array<{ code: string; index: number }> = [];
  for (const item of creditCandidates) {
    if (item.side === '购买方' || item.side === '销售方') {
      candidates.add(
        `${item.side}统一社会信用代码`,
        item.code,
        'template_fallback',
        0,
        item.index,
      );
      assignedSides.add(item.side);
    } else {
      unassigned.push({ code: item.code, index: item.index });
    }
  }

  const fallbackSides = (['购买方', '销售方'] as const).filter(
    (s) => !assignedSides.has(s),
  );
  for (let i = 0; i < Math.min(unassigned.length, fallbackSides.length); i++) {
    candidates.add(
      `${fallbackSides[i]}统一社会信用代码`,
      unassigned[i].code,
      'template_fallback',
      0,
      unassigned[i].index,
    );
  }

  const currencyValues: string[] = [];
  const globalCurrencyPat = new RegExp(CURRENCY_MONEY_PATTERN.source, 'g');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    globalCurrencyPat.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = globalCurrencyPat.exec(line)) !== null) {
      const norm = normalizeMoney(m[0]);
      if (!currencyValues.includes(norm)) {
        currencyValues.push(norm);
      }
      if (currencyValues.length === 1) {
        candidates.add('金额', norm, 'template_fallback', 0, i);
      } else if (currencyValues.length === 2) {
        candidates.add('税额', norm, 'template_fallback', 0, i);
      }
      candidates.add('价税合计', norm, 'template_fallback', 0, i);
    }
  }

  // Lowercase anchor ("小写") takes priority for total amount
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const pos = line.indexOf('小写');
    if (pos < 0) continue;
    const tail = line.slice(pos + 2);
    LOWERCASE_TOTAL_MONEY_PATTERN.lastIndex = 0;
    const sameLineMatches: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = LOWERCASE_TOTAL_MONEY_PATTERN.exec(tail)) !== null) {
      sameLineMatches.push(m[1]);
    }
    if (sameLineMatches.length > 0) {
      candidates.add(
        '价税合计',
        normalizeMoney(sameLineMatches[sameLineMatches.length - 1]),
        'template_anchor',
        0,
        i,
      );
      break;
    }

    const followingCands: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      globalCurrencyPat.lastIndex = 0;
      let fm: RegExpExecArray | null;
      while ((fm = globalCurrencyPat.exec(lines[j])) !== null) {
        followingCands.push(fm[0]);
      }
    }
    if (followingCands.length > 0) {
      candidates.add(
        '价税合计',
        normalizeMoney(followingCands[followingCands.length - 1]),
        'template_anchor',
        0,
        i,
      );
      break;
    }
  }

  for (const line of lines) {
    if (line.includes('*')) {
      const cleaned = cleanText(line).replace(/^\*+|\*+$/g, '');
      if (cleaned) {
        candidates.add('项目名称', cleaned, 'template_fallback');
        break;
      }
    }
  }

  const nameCands: string[] = [];
  const fullCredit = new RegExp(`^${CREDIT_CODE_PATTERN.source}$`);
  const fullDate = new RegExp(`^${DATE_PATTERN.source}$`);
  const fullInv = new RegExp(`^${INVOICE_NUMBER_PATTERN.source}$`);
  const fullMoney = new RegExp(`^${MONEY_PATTERN.source}$`);

  for (let i = 0; i < lines.length; i++) {
    const value = cleanText(lines[i]);
    if (
      isLayoutText(value) ||
      value.includes(':') ||
      value.includes('：') ||
      fullCredit.test(value.toUpperCase()) ||
      fullDate.test(value) ||
      fullInv.test(value) ||
      fullMoney.test(value) ||
      value.includes('圆整') ||
      value.startsWith('¥') ||
      value.startsWith('￥')
    ) {
      continue;
    }
    if (/[\u4e00-\u9fff]/.test(value) && value.length >= 4) {
      nameCands.push(value);
      if (nameCands.length === 1) {
        candidates.add('购买方名称', value, 'heuristic', 0, i);
      } else if (nameCands.length === 2) {
        candidates.add('销售方名称', value, 'heuristic', 0, i);
        break;
      }
    }
  }
}
