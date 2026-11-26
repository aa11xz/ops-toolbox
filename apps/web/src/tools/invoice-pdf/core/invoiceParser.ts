import {
  CandidateCollector,
  resolveCandidates,
  type BoundingBox,
  type TextItem,
  type TextRecord,
} from './fieldCandidates';
import {
  CREDIT_CODE_PATTERN,
  CURRENCY_MONEY_PATTERN,
  DATE_PATTERN,
  FIELD_ORDER,
  INVOICE_NUMBER_PATTERN,
  LABEL_ALIASES,
  LAYOUT_LABELS,
  MONEY_PATTERN,
  PERCENT_PATTERN,
} from './fieldDefinitions';
import { collectTemplateFallbackCandidates } from './invoiceTemplate';

function cleanText(val: unknown): string {
  return String(val ?? '')
    .replace(/\s+/g, '')
    .trim();
}

function normalizeMoney(val: string): string {
  return val.replace(/[¥￥,]/g, '').trim();
}

function normalizeLabel(val: string): string | null {
  let label = cleanText(val).replace(/[:：]+$/, '');
  label = label.replace(/（/g, '').replace(/）/g, '');
  return LABEL_ALIASES[label] ?? null;
}

function looksLikeLabel(val: string): boolean {
  const normalized = cleanText(val);
  const stripped = normalized.replace(/[:：]+$/, '');
  for (const label of Object.keys(LABEL_ALIASES)) {
    if (
      normalized.startsWith(`${label}:`) ||
      normalized.startsWith(`${label}：`) ||
      stripped === label
    ) {
      return true;
    }
  }
  return false;
}

function isLayoutLabel(val: string): boolean {
  const normalized = cleanText(val).replace(/[:：]+$/, '');
  return (
    looksLikeLabel(val) ||
    LAYOUT_LABELS.has(normalized) ||
    normalized.startsWith('税率') ||
    new Set(['购', '买', '方', '销', '售', '信', '息', '合', '计', '备', '注']).has(
      normalized,
    )
  );
}

function valueMatchesField(field: string, value: string): boolean {
  const normalized = cleanText(value);
  if (!normalized || isLayoutLabel(normalized)) return false;
  if (field === '发票号码') return INVOICE_NUMBER_PATTERN.test(normalized);
  if (field === '开票日期') return DATE_PATTERN.test(normalized);
  if (field.includes('统一社会信用代码')) {
    return CREDIT_CODE_PATTERN.test(normalized.toUpperCase());
  }
  if (field === '金额' || field === '税额' || field === '单价') {
    return MONEY_PATTERN.test(normalized);
  }
  if (field === '价税合计') {
    return CURRENCY_MONEY_PATTERN.test(normalized) || MONEY_PATTERN.test(normalized);
  }
  if (field === '价税合计大写') {
    return /[壹贰叁肆伍陆柒捌玖拾佰仟万亿零〇两元圆角分整正]/.test(normalized);
  }
  if (field === '税率/征收率') return PERCENT_PATTERN.test(normalized);
  if (field === '数量') return /^[-+]?\d+(?:\.\d+)?$/.test(normalized);
  return true;
}

function normalizeValue(field: string, value: string): string {
  let v = cleanText(value);
  if (field === '金额' || field === '税额' || field === '单价' || field === '价税合计') {
    v = normalizeMoney(v);
  }
  return v;
}

function parseSameLine(line: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  const normalized = cleanText(line);
  if (!normalized.includes(':') && !normalized.includes('：')) return pairs;

  for (const segment of normalized.split(/[;；]/)) {
    const match = /^(.+?)[:：](.*)$/.exec(segment);
    if (!match) continue;
    const label = normalizeLabel(match[1]);
    const value = cleanText(match[2]);
    if (label !== null && value && normalizeLabel(value) === null) {
      pairs.push([label, value]);
    }
  }
  return pairs;
}

function resolveContextField(
  field: string,
  record: TextRecord,
  pageCenterX: number | null,
  context: string | null,
): string {
  const suffixes: Record<string, string> = {
    名称: '名称',
    '统一社会信用代码/纳税人识别号': '统一社会信用代码',
    开户银行: '开户银行',
    银行账号: '银行账号',
  };
  const suffix = suffixes[field];
  if (!suffix) return field;

  if (context === '购买方' || context === '销售方') {
    return `${context}${suffix}`;
  }
  if (record.bbox && pageCenterX !== null) {
    const centerX = (record.bbox[0] + record.bbox[2]) / 2;
    const side = centerX < pageCenterX ? '购买方' : '销售方';
    return `${side}${suffix}`;
  }
  return field;
}

const TABLE_FIELDS = new Set([
  '项目名称',
  '规格型号',
  '单位',
  '数量',
  '单价',
  '金额',
  '税率/征收率',
  '税额',
]);

function findSpatialValue(
  records: TextRecord[],
  labelIndex: number,
  field: string,
  usedIndices: Set<number>,
): number | null {
  const labelRecord = records[labelIndex];
  if (!labelRecord.bbox) return null;

  const [lx0, ly0, lx1, ly1] = labelRecord.bbox;
  const labelCenterX = (lx0 + lx1) / 2;
  const labelCenterY = (ly0 + ly1) / 2;
  const labelHeight = Math.max(1.0, ly1 - ly0);

  let columnBounds: [number, number] | null = null;
  if (TABLE_FIELDS.has(field)) {
    const headerCenters: Array<{ hx: number; index: number }> = [];
    for (let i = 0; i < records.length; i++) {
      const h = records[i];
      if (!h.bbox) continue;
      const hf = normalizeLabel(h.text);
      if (!hf || !TABLE_FIELDS.has(hf)) continue;
      const hy = (h.bbox[1] + h.bbox[3]) / 2;
      if (Math.abs(hy - labelCenterY) <= 5.0) {
        headerCenters.push({ hx: (h.bbox[0] + h.bbox[2]) / 2, index: i });
      }
    }
    headerCenters.sort((a, b) => a.hx - b.hx);
    const pos = headerCenters.findIndex((item) => item.index === labelIndex);
    if (pos >= 0) {
      const left =
        pos > 0 ? (headerCenters[pos - 1].hx + labelCenterX) / 2 : Number.NEGATIVE_INFINITY;
      const right =
        pos + 1 < headerCenters.length
          ? (labelCenterX + headerCenters[pos + 1].hx) / 2
          : Number.POSITIVE_INFINITY;
      columnBounds = [left, right];
    }
  }

  const candidates: Array<{ score: number; index: number }> = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (i === labelIndex || usedIndices.has(i) || !rec.bbox) continue;
    if (isLayoutLabel(rec.text) || parseSameLine(rec.text).length > 0) continue;
    if (!valueMatchesField(field, rec.text)) continue;

    const [x0, y0, x1, y1] = rec.bbox;
    const centerX = (x0 + x1) / 2;
    const centerY = (y0 + y1) / 2;
    if (columnBounds && (centerX < columnBounds[0] || centerX > columnBounds[1])) {
      continue;
    }

    const vDist = Math.abs(centerY - labelCenterY);
    const valHeight = Math.max(1.0, y1 - y0);
    const allowedV = Math.max(5.0, (labelHeight + valHeight) * 0.9);
    if (vDist > allowedV) continue;

    const hDist = Math.abs(centerX - labelCenterX);
    candidates.push({ score: vDist * 1000 + hDist, index: i });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0].index;
}

function toRecords(inputs: Array<string | TextItem>): TextRecord[] {
  const out: TextRecord[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const item = inputs[i];
    const rawText = typeof item === 'string' ? item : item.text;
    const bbox: BoundingBox | null = typeof item === 'string' ? null : item.bbox;
    const cleaned = cleanText(rawText);
    if (cleaned) {
      out.push({ text: cleaned, bbox, index: i });
    }
  }
  return out;
}

export function parseTextList(inputs: Array<string | TextItem>): Record<string, string> {
  const records = toRecords(inputs);
  const candidates = new CandidateCollector();
  const usedValueIndices = new Set<number>();
  let context: string | null = null;

  const allX: number[] = [];
  for (const r of records) {
    if (r.bbox) allX.push(r.bbox[0], r.bbox[2]);
  }
  const pageCenterX =
    allX.length > 0 ? (Math.min(...allX) + Math.max(...allX)) / 2 : null;

  // Pass 1: same-line and spatial matching
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const line = rec.text;
    if (line.includes('购买方信息') || line === '购买方') context = '购买方';
    else if (line.includes('销售方信息') || line === '销售方') context = '销售方';

    let lineCtx = context;
    if (line.includes('购方') || line.includes('购买方')) lineCtx = '购买方';
    else if (line.includes('销方') || line.includes('销售方')) lineCtx = '销售方';

    for (const [f, val] of parseSameLine(line)) {
      const resolvedField = resolveContextField(f, rec, pageCenterX, lineCtx);
      const norm = normalizeValue(resolvedField, val);
      if (norm) candidates.add(resolvedField, norm, 'same_line', 0, i);
    }

    const label = normalizeLabel(line);
    if (!label) continue;
    const resolvedField = resolveContextField(label, rec, pageCenterX, lineCtx);
    const valIdx = findSpatialValue(records, i, resolvedField, usedValueIndices);
    if (valIdx !== null) {
      const valRec = records[valIdx];
      let score = 0;
      if (rec.bbox && valRec.bbox) {
        const lc = (rec.bbox[0] + rec.bbox[2]) / 2;
        const vc = (valRec.bbox[0] + valRec.bbox[2]) / 2;
        score = Math.abs(lc - vc);
      }
      const norm = normalizeValue(resolvedField, valRec.text);
      if (norm) candidates.add(resolvedField, norm, 'spatial', score, valIdx);
      usedValueIndices.add(valIdx);
    }
  }

  // Pass 2: split-line label -> next-line value fallback
  let pendingField: string | null = null;
  context = null;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const line = rec.text;
    if (line.includes('购买方信息') || line === '购买方') context = '购买方';
    else if (line.includes('销售方信息') || line === '销售方') context = '销售方';

    if (parseSameLine(line).length > 0) {
      pendingField = null;
      continue;
    }

    const label = normalizeLabel(line);
    if (label !== null) {
      pendingField = resolveContextField(label, rec, pageCenterX, context);
      continue;
    }

    if (
      pendingField !== null &&
      !usedValueIndices.has(i) &&
      valueMatchesField(pendingField, line)
    ) {
      const norm = normalizeValue(pendingField, line);
      if (norm) candidates.add(pendingField, norm, 'split_line', 0, i);
      usedValueIndices.add(i);
      pendingField = null;
    } else if (pendingField !== null) {
      pendingField = null;
    }
  }

  collectTemplateFallbackCandidates(records, candidates);
  return resolveCandidates(candidates.all(), FIELD_ORDER);
}
