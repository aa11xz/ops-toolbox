import type { RecognitionMode, RulePreset } from '../schema';
import {
  extractTrackingMatches,
  isValidTrackingNumber,
  looksLikeTimestamp,
  normalizeTrackingText,
} from './numberRules';

export type BBox = [number, number, number, number]; // [x0, y0, x1, y1]
export type Point2D = [number, number];
export type BarcodeQuad = [Point2D, Point2D, Point2D, Point2D];

export interface BarcodeCandidate {
  value: string;
  format: string;
  position: BarcodeQuad | null;
  bbox: BBox | null;
  area: number;
}

export interface OcrTextRow {
  text: string;
  bbox: BBox;
  confidence: number | null;
}

export interface OcrCandidate {
  value: string;
  confidence: number | null;
  bbox: BBox | null;
}

export type WaybillStatus =
  | 'dual_matched'
  | 'barcode_verified'
  | 'conflict'
  | 'multiple_barcodes'
  | 'ocr_only_review'
  | 'multiple_ocr_candidates'
  | 'not_found'
  | 'error';

export const WAYBILL_STATUS_LABELS: Record<WaybillStatus, string> = {
  dual_matched: '条码与 AI 双重一致',
  barcode_verified: '条码已识别',
  conflict: '条码与 AI 冲突，待核对',
  multiple_barcodes: '检测到多个不同单号，待点选',
  ocr_only_review: 'AI 识别，建议核对',
  multiple_ocr_candidates: 'AI 发现多个候选号，待点选',
  not_found: '未识别到单号',
  error: '图片读取失败',
};

export interface HighlightAnnotation {
  kind: 'barcode' | 'ocr';
  label: string;
  value: string;
  bbox: BBox;
}

export interface RecognitionOutput {
  barcodeValues: string[];
  barcodeFormats: string[];
  ocrCandidates: OcrCandidate[];
  acceptedNumber: string | null;
  suggestedNumber: string | null;
  status: WaybillStatus;
  detail: string;
  usedOcr: boolean;
  annotations: HighlightAnnotation[];
  focusBbox: BBox | null;
}

interface NumericFragmentGroup {
  value: string;
  confidence: number | null;
  bbox: BBox;
  vertical: boolean;
}

const OCR_CONFLICT_MIN_CONFIDENCE = 0.6;
const OCR_SUGGESTION_MIN_CONFIDENCE = 0.85;
const OCR_SUGGESTION_MIN_GAP = 0.2;

export function quadToBBox(quad: BarcodeQuad | null): BBox | null {
  if (!quad) return null;
  const xs = quad.map((p) => p[0]);
  const ys = quad.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const x1 = Math.max(...xs);
  const y1 = Math.max(...ys);
  if (x1 <= x0 || y1 <= y0) return null;
  return [x0, y0, x1, y1];
}

export function bboxArea(bbox: BBox | null): number {
  if (!bbox) return 0;
  return Math.max(0, bbox[2] - bbox[0]) * Math.max(0, bbox[3] - bbox[1]);
}

export function unionBBoxes(boxes: Array<BBox | null | undefined>): BBox | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let found = false;
  for (const b of boxes) {
    if (!b) continue;
    found = true;
    if (b[0] < x0) x0 = b[0];
    if (b[1] < y0) y0 = b[1];
    if (b[2] > x1) x1 = b[2];
    if (b[3] > y1) y1 = b[3];
  }
  return found ? [x0, y0, x1, y1] : null;
}

function bboxOverlapRatio(first: BBox, second: BBox): number {
  const x0 = Math.max(first[0], second[0]);
  const y0 = Math.max(first[1], second[1]);
  const x1 = Math.min(first[2], second[2]);
  const y1 = Math.min(first[3], second[3]);
  const intersection = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const firstArea = bboxArea(first);
  const secondArea = bboxArea(second);
  const smallerArea = Math.min(firstArea, secondArea);
  return smallerArea > 0 ? intersection / smallerArea : 0;
}

/**
 * Merge adjacent alphanumeric/digit OCR boxes along the same baseline to recover split tracking numbers.
 * Ported from services/ocr-worker/pipelines/tracking_number/recognizer.py.
 */
export function buildNumericFragmentGroups(rows: OcrTextRow[]): NumericFragmentGroup[] {
  interface Fragment {
    text: string;
    score: number | null;
    bbox: BBox;
    vertical: boolean;
  }

  const fragments: Fragment[] = [];
  for (const row of rows) {
    const norm = row.text.normalize('NFKC').toUpperCase().trim();
    if (!norm || !/^[A-Z0-9\s\-‐‑–—]+$/.test(norm)) continue;
    const compact = normalizeTrackingText(norm);
    // Only consider fragments that are mostly digits or short courier prefixes (e.g. "SF", "YT", "7531")
    const isShortPrefix = /^(?:SF|YT|JT|JD|JDV|JDVA|DPK|KY|TT)$/.test(compact);
    const isDigits = /^\d+$/.test(compact);
    const isPrefixPlusDigits = /^(?:SF|YT|JT|JD|JDV|JDVA|DPK|KY|TT)\d+$/.test(compact);
    if (!isShortPrefix && !isDigits && !isPrefixPlusDigits) continue;
    if (!compact || compact.length > 16) continue;

    const width = row.bbox[2] - row.bbox[0];
    const height = row.bbox[3] - row.bbox[1];
    if (width <= 0 || height <= 0) continue;
    const vertical = height > width * 1.5;
    fragments.push({
      text: compact,
      score: row.confidence !== null && Number.isFinite(row.confidence) ? row.confidence : null,
      bbox: row.bbox,
      vertical,
    });
  }

  const parents = fragments.map((_, idx) => idx);
  const find = (i: number): number => {
    let cur = i;
    while (parents[cur] !== cur) {
      parents[cur] = parents[parents[cur]];
      cur = parents[cur];
    }
    return cur;
  };

  for (let i = 0; i < fragments.length; i++) {
    for (let j = i + 1; j < fragments.length; j++) {
      const a = fragments[i];
      const b = fragments[j];
      if (a.vertical !== b.vertical) continue;

      const aCross: [number, number] = a.vertical
        ? [a.bbox[0], a.bbox[2]]
        : [a.bbox[1], a.bbox[3]];
      const bCross: [number, number] = b.vertical
        ? [b.bbox[0], b.bbox[2]]
        : [b.bbox[1], b.bbox[3]];
      const aMain: [number, number] = a.vertical
        ? [a.bbox[1], a.bbox[3]]
        : [a.bbox[0], a.bbox[2]];
      const bMain: [number, number] = b.vertical
        ? [b.bbox[1], b.bbox[3]]
        : [b.bbox[0], b.bbox[2]];

      const crossOverlap = Math.max(
        0,
        Math.min(aCross[1], bCross[1]) - Math.max(aCross[0], bCross[0]),
      );
      const minCrossSize = Math.min(aCross[1] - aCross[0], bCross[1] - bCross[0]);
      if (minCrossSize <= 0 || crossOverlap / minCrossSize < 0.35) continue;

      const mainOverlap = Math.max(
        0,
        Math.min(aMain[1], bMain[1]) - Math.max(aMain[0], bMain[0]),
      );
      const minMainSize = Math.min(aMain[1] - aMain[0], bMain[1] - bMain[0]);
      if (minMainSize > 0 && mainOverlap / minMainSize > 0.2) continue;

      const gap = Math.max(0, bMain[0] - aMain[1], aMain[0] - bMain[1]);
      if (gap > Math.max(10, 0.7 * minCrossSize)) continue;

      const ra = find(i);
      const rb = find(j);
      if (ra !== rb) parents[rb] = ra;
    }
  }

  const grouped = new Map<number, Fragment[]>();
  for (let i = 0; i < fragments.length; i++) {
    const root = find(i);
    const list = grouped.get(root);
    if (list) list.push(fragments[i]);
    else grouped.set(root, [fragments[i]]);
  }

  const result: NumericFragmentGroup[] = [];
  for (const rawGroup of grouped.values()) {
    const vertical = rawGroup[0].vertical;
    const dropped = new Set<number>();

    for (let i = 0; i < rawGroup.length; i++) {
      for (let j = i + 1; j < rawGroup.length; j++) {
        const a = rawGroup[i];
        const b = rawGroup[j];
        const aMain: [number, number] = vertical
          ? [a.bbox[1], a.bbox[3]]
          : [a.bbox[0], a.bbox[2]];
        const bMain: [number, number] = vertical
          ? [b.bbox[1], b.bbox[3]]
          : [b.bbox[0], b.bbox[2]];
        const overlap = Math.max(
          0,
          Math.min(aMain[1], bMain[1]) - Math.max(aMain[0], bMain[0]),
        );
        const smallerWidth = Math.min(aMain[1] - aMain[0], bMain[1] - bMain[0]);
        if (smallerWidth > 0 && overlap / smallerWidth > 0.2) {
          if (a.text.length < b.text.length) dropped.add(i);
          else if (b.text.length < a.text.length) dropped.add(j);
          else if (a.score !== null && b.score !== null) {
            dropped.add(a.score < b.score ? i : j);
          }
        }
      }
    }

    const group = rawGroup.filter((_, idx) => !dropped.has(idx));
    if (group.length === 0) continue;

    group.sort((a, b) => (vertical ? a.bbox[1] - b.bbox[1] : a.bbox[0] - b.bbox[0]));
    const value = group.map((g) => g.text).join('');
    if (value.length > 18) continue;

    const scores = group.map((g) => g.score).filter((s): s is number => s !== null);
    const confidence = scores.length > 0 ? Math.min(...scores) : null;
    const bbox: BBox = [
      Math.min(...group.map((g) => g.bbox[0])),
      Math.min(...group.map((g) => g.bbox[1])),
      Math.max(...group.map((g) => g.bbox[2])),
      Math.max(...group.map((g) => g.bbox[3])),
    ];
    result.push({ value, confidence, bbox, vertical });
  }

  return result;
}

export function extractOcrCandidates(rows: OcrTextRow[], preset: RulePreset): OcrCandidate[] {
  const candidates = new Map<string, OcrCandidate>();

  for (const row of rows) {
    const score =
      row.confidence !== null && Number.isFinite(row.confidence) ? row.confidence : null;
    for (const value of extractTrackingMatches(row.text, preset)) {
      const prev = candidates.get(value);
      if (
        !prev ||
        (score !== null && (prev.confidence === null || score > prev.confidence))
      ) {
        candidates.set(value, { value, confidence: score, bbox: row.bbox });
      }
    }
  }

  const fragmentGroups = buildNumericFragmentGroups(rows);
  for (const group of fragmentGroups) {
    if (!isValidTrackingNumber(group.value, preset)) continue;
    const prev = candidates.get(group.value);
    if (
      !prev ||
      (group.confidence !== null &&
        (prev.confidence === null || group.confidence > prev.confidence))
    ) {
      candidates.set(group.value, {
        value: group.value,
        confidence: group.confidence,
        bbox: group.bbox,
      });
    }
  }

  // Drop truncated fragments overlapped by a fuller stitched candidate
  const partialValues = new Set<string>();
  for (const cand of candidates.values()) {
    if (!cand.bbox) continue;
    for (const group of fragmentGroups) {
      if (
        group.value.length > cand.value.length &&
        group.value.length - cand.value.length <= 2 &&
        group.value.includes(cand.value) &&
        bboxOverlapRatio(cand.bbox, group.bbox) >= 0.55
      ) {
        partialValues.add(cand.value);
        break;
      }
    }
  }
  for (const v of partialValues) {
    candidates.delete(v);
  }
  for (const v of Array.from(candidates.keys())) {
    if (looksLikeTimestamp(v)) candidates.delete(v);
  }

  return Array.from(candidates.values()).sort((a, b) => {
    const aHas = a.confidence !== null ? 1 : 0;
    const bHas = b.confidence !== null ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    const diff = (b.confidence ?? 0) - (a.confidence ?? 0);
    if (diff !== 0) return diff;
    return b.value.localeCompare(a.value);
  });
}

export function isBelowBarcode(barcode: BarcodeCandidate, candidate: OcrCandidate): boolean {
  if (!barcode.position || !candidate.bbox) return false;
  const [tl, tr, bl, br] = barcode.position;
  let axisX = tr[0] - tl[0];
  let axisY = tr[1] - tl[1];
  const width = Math.hypot(axisX, axisY);
  let downX = (bl[0] + br[0] - (tl[0] + tr[0])) / 2;
  let downY = (bl[1] + br[1] - (tl[1] + tr[1])) / 2;
  const height = Math.hypot(downX, downY);
  if (width <= 1 || height <= 1) return false;

  axisX /= width;
  axisY /= width;
  downX /= height;
  downY /= height;

  const bcX = (tl[0] + tr[0] + bl[0] + br[0]) / 4;
  const bcY = (tl[1] + tr[1] + bl[1] + br[1]) / 4;
  const [x0, y0, x1, y1] = candidate.bbox;
  const tx = (x0 + x1) / 2;
  const ty = (y0 + y1) / 2;
  const dx = tx - bcX;
  const dy = ty - bcY;
  const along = dx * axisX + dy * axisY;
  const below = dx * downX + dy * downY;

  return Math.abs(along) <= width * 0.8 && below >= height * 0.25 && below <= height * 2.8;
}

/**
 * Deduplicate identical barcodes (e.g. top main barcode + bottom stub barcode on one waybill),
 * ordering distinct barcode values by largest bounding box area descending.
 */
export function groupDistinctBarcodes(barcodes: BarcodeCandidate[]): {
  distinctValues: string[];
  formats: string[];
  primaryByValue: Map<string, BarcodeCandidate>;
} {
  const byValue = new Map<string, BarcodeCandidate>();
  const formats = new Set<string>();

  for (const bc of barcodes) {
    if (bc.format) formats.add(bc.format);
    const prev = byValue.get(bc.value);
    if (!prev || bc.area > prev.area) {
      byValue.set(bc.value, bc);
    }
  }

  const distinctValues = Array.from(byValue.keys()).sort((a, b) => {
    const areaA = byValue.get(a)?.area ?? 0;
    const areaB = byValue.get(b)?.area ?? 0;
    if (areaA !== areaB) return areaB - areaA;
    return a.localeCompare(b);
  });

  return {
    distinctValues,
    formats: Array.from(formats).sort(),
    primaryByValue: byValue,
  };
}

export function combineRecognition(
  barcodes: BarcodeCandidate[],
  ocrCandidates: OcrCandidate[],
  mode: RecognitionMode,
  usedOcr: boolean,
): RecognitionOutput {
  const { distinctValues, formats, primaryByValue } = groupDistinctBarcodes(barcodes);
  const ocrValues = new Set(ocrCandidates.map((c) => c.value));

  const annotations: HighlightAnnotation[] = [];
  distinctValues.forEach((val, idx) => {
    const bc = primaryByValue.get(val);
    if (bc?.bbox) {
      annotations.push({
        kind: 'barcode',
        label: distinctValues.length > 1 ? `条码 ${idx + 1}` : '条码',
        value: val,
        bbox: bc.bbox,
      });
    }
  });
  ocrCandidates.slice(0, 4).forEach((cand, idx) => {
    if (cand.bbox) {
      annotations.push({
        kind: 'ocr',
        label: ocrCandidates.length > 1 ? `AI候选 ${idx + 1}` : 'AI数字行',
        value: cand.value,
        bbox: cand.bbox,
      });
    }
  });

  // Case 1: Multiple DISTINCT valid barcodes in one photo -> NEVER guess (一图一单 rule)
  if (distinctValues.length > 1) {
    const focusBbox = unionBBoxes(distinctValues.map((v) => primaryByValue.get(v)?.bbox));
    return {
      barcodeValues: distinctValues,
      barcodeFormats: formats,
      ocrCandidates,
      acceptedNumber: null,
      suggestedNumber: distinctValues[0], // largest barcode first for quick 1-click choice
      status: 'multiple_barcodes',
      detail: `图片中扫出 ${distinctValues.length} 个不同的有效单号（可能是旧单未撕或拍到旁边包裹），请核对原图点选正确单号。`,
      usedOcr,
      annotations,
      focusBbox,
    };
  }

  // Case 2: Exactly 1 unique valid barcode (including main + stub duplicate merged)
  if (distinctValues.length === 1) {
    const number = distinctValues[0];
    const mainBc = primaryByValue.get(number);
    const sameCount = barcodes.filter((b) => b.value === number).length;

    if (!usedOcr && mode === 'smart_cascade') {
      return {
        barcodeValues: distinctValues,
        barcodeFormats: formats,
        ocrCandidates,
        acceptedNumber: number,
        suggestedNumber: number,
        status: 'barcode_verified',
        detail:
          sameCount > 1
            ? `主副联 ${sameCount} 处条码校验一致，已自动合并采用。`
            : '一维条码校验位通过，已直接采用。',
        usedOcr: false,
        annotations,
        focusBbox: mainBc?.bbox ?? null,
      };
    }

    if (ocrValues.has(number)) {
      const matchedOcr = ocrCandidates.find((c) => c.value === number);
      return {
        barcodeValues: distinctValues,
        barcodeFormats: formats,
        ocrCandidates,
        acceptedNumber: number,
        suggestedNumber: number,
        status: 'dual_matched',
        detail: '条码解码与 AI 文字识别完全一致，已自动采用。',
        usedOcr,
        annotations,
        focusBbox: unionBBoxes([mainBc?.bbox, matchedOcr?.bbox]),
      };
    }

    const relevantOcr = ocrCandidates.filter(
      (c) =>
        (c.confidence === null || c.confidence >= OCR_CONFLICT_MIN_CONFIDENCE) &&
        barcodes.some((bc) => isBelowBarcode(bc, c)),
    );
    const hasPositions = barcodes.some((bc) => bc.position !== null);
    const confidentOcr = ocrCandidates.filter(
      (c) => c.confidence === null || c.confidence >= OCR_CONFLICT_MIN_CONFIDENCE,
    );

    if (relevantOcr.length > 0 || (!hasPositions && confidentOcr.length > 0)) {
      return {
        barcodeValues: distinctValues,
        barcodeFormats: formats,
        ocrCandidates,
        acceptedNumber: null,
        suggestedNumber: number,
        status: 'conflict',
        detail: '条码号码与下方 AI 读出的数字不一致，请对照原图确认。',
        usedOcr,
        annotations,
        focusBbox: unionBBoxes([mainBc?.bbox, relevantOcr[0]?.bbox ?? confidentOcr[0]?.bbox]),
      };
    }

    return {
      barcodeValues: distinctValues,
      barcodeFormats: formats,
      ocrCandidates,
      acceptedNumber: number,
      suggestedNumber: number,
      status: 'barcode_verified',
      detail: '条码校验通过（AI 未读出冲突号码），已自动采用。',
      usedOcr,
      annotations,
      focusBbox: mainBc?.bbox ?? null,
    };
  }

  // Case 3: No barcode found; check OCR candidates
  if (ocrCandidates.length === 1) {
    const only = ocrCandidates[0];
    return {
      barcodeValues: [],
      barcodeFormats: [],
      ocrCandidates,
      acceptedNumber: null,
      suggestedNumber: only.value,
      status: 'ocr_only_review',
      detail: '条码未扫出，仅靠本地 AI 识别出印刷单号，建议瞄一眼放大图按回车确认。',
      usedOcr,
      annotations,
      focusBbox: only.bbox,
    };
  }

  if (ocrCandidates.length > 1) {
    const best = ocrCandidates[0];
    const second = ocrCandidates[1];
    if (
      best.confidence !== null &&
      best.confidence >= OCR_SUGGESTION_MIN_CONFIDENCE &&
      second.confidence !== null &&
      best.confidence - second.confidence >= OCR_SUGGESTION_MIN_GAP
    ) {
      return {
        barcodeValues: [],
        barcodeFormats: [],
        ocrCandidates,
        acceptedNumber: null,
        suggestedNumber: best.value,
        status: 'ocr_only_review',
        detail: '条码未扫出，本地 AI 优先推荐高置信度候选号，请核对原图确认。',
        usedOcr,
        annotations,
        focusBbox: best.bbox,
      };
    }
    return {
      barcodeValues: [],
      barcodeFormats: [],
      ocrCandidates,
      acceptedNumber: null,
      suggestedNumber: best.value,
      status: 'multiple_ocr_candidates',
      detail: `本地 AI 读出 ${ocrCandidates.length} 个可能的单号，请点选正确的一个。`,
      usedOcr,
      annotations,
      focusBbox: unionBBoxes(ocrCandidates.slice(0, 3).map((c) => c.bbox)),
    };
  }

  return {
    barcodeValues: [],
    barcodeFormats: [],
    ocrCandidates: [],
    acceptedNumber: null,
    suggestedNumber: null,
    status: 'not_found',
    detail: '条码和本地 AI 均未识别到符合当前规则的单号，请查看原图手动录入或切换单号规则。',
    usedOcr,
    annotations,
    focusBbox: null,
  };
}

export interface DuplicateCheckInput {
  id: string;
  finalNumber: string;
}

/**
 * Find all item IDs that share the same non-empty final tracking number across the batch.
 */
export function findDuplicateNumberMap(
  items: DuplicateCheckInput[],
): Map<string, string[]> {
  const numberToIds = new Map<string, string[]>();
  for (const item of items) {
    const num = normalizeTrackingText(item.finalNumber);
    if (!num) continue;
    const list = numberToIds.get(num);
    if (list) list.push(item.id);
    else numberToIds.set(num, [item.id]);
  }
  const duplicates = new Map<string, string[]>();
  for (const [num, ids] of numberToIds.entries()) {
    if (ids.length > 1) {
      duplicates.set(num, ids);
    }
  }
  return duplicates;
}
