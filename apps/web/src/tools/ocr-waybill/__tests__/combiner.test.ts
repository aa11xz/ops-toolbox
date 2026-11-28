import { describe, expect, it } from 'vitest';
import {
  combineRecognition,
  extractOcrCandidates,
  findDuplicateNumberMap,
  type BarcodeCandidate,
  type OcrTextRow,
} from '../core/combiner';

function makeBarcode(
  value: string,
  bbox: [number, number, number, number],
  format = 'Code128',
): BarcodeCandidate {
  const [x0, y0, x1, y1] = bbox;
  return {
    value,
    format,
    position: [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
    ],
    bbox,
    area: (x1 - x0) * (y1 - y0),
  };
}

describe('waybill combiner & multi-barcode guardrails', () => {
  it('auto-accepts single unique barcode and merges identical main + stub barcodes', () => {
    const main = makeBarcode('75800000123456', [50, 40, 450, 120]);
    const stub = makeBarcode('75800000123456', [80, 420, 320, 470]);
    const res = combineRecognition([main, stub], [], 'smart_cascade', false);

    expect(res.status).toBe('barcode_verified');
    expect(res.acceptedNumber).toBe('75800000123456');
    expect(res.barcodeValues).toEqual(['75800000123456']);
    expect(res.detail).toContain('主副联');
  });

  it('intercepts photos containing multiple DISTINCT barcodes and ranks larger barcode first', () => {
    const smallOld = makeBarcode('1190000012345', [20, 20, 160, 60]);
    const largeMain = makeBarcode('SF1000000012345', [50, 100, 500, 200]);
    const res = combineRecognition([smallOld, largeMain], [], 'smart_cascade', false);

    expect(res.status).toBe('multiple_barcodes');
    expect(res.acceptedNumber).toBeNull();
    expect(res.barcodeValues).toEqual(['SF1000000012345', '1190000012345']);
    expect(res.suggestedNumber).toBe('SF1000000012345');
    expect(res.annotations.length).toBe(2);
  });

  it('detects conflict when barcode disagrees with high-confidence OCR right below it', () => {
    const bc = makeBarcode('75800000123456', [50, 50, 450, 120]);
    const ocr = extractOcrCandidates(
      [{ text: '75800000123459', bbox: [70, 135, 430, 165], confidence: 0.93 }],
      'mainstream_cn',
    );
    const res = combineRecognition([bc], ocr, 'strict_dual', true);

    expect(res.status).toBe('conflict');
    expect(res.acceptedNumber).toBeNull();
    expect(res.suggestedNumber).toBe('75800000123456');
  });

  it('marks dual_matched when barcode and OCR agree', () => {
    const bc = makeBarcode('YT8000000012345', [50, 50, 450, 120]);
    const ocr = extractOcrCandidates(
      [{ text: 'YT8000000012345', bbox: [70, 135, 430, 165], confidence: 0.97 }],
      'mainstream_cn',
    );
    const res = combineRecognition([bc], ocr, 'strict_dual', true);

    expect(res.status).toBe('dual_matched');
    expect(res.acceptedNumber).toBe('YT8000000012345');
  });

  it('stitches adjacent split OCR numeric/prefix boxes and ignores timestamps', () => {
    const rows: OcrTextRow[] = [
      { text: 'SF', bbox: [60, 140, 100, 170], confidence: 0.96 },
      { text: '1000000', bbox: [106, 140, 240, 170], confidence: 0.95 },
      { text: '012345', bbox: [248, 141, 360, 171], confidence: 0.94 },
      { text: '20261128141500', bbox: [60, 260, 320, 285], confidence: 0.99 },
    ];
    const cands = extractOcrCandidates(rows, 'mainstream_cn');
    expect(cands.map((c) => c.value)).toEqual(['SF1000000012345']);

    const res = combineRecognition([], cands, 'smart_cascade', true);
    expect(res.status).toBe('ocr_only_review');
    expect(res.acceptedNumber).toBeNull();
    expect(res.suggestedNumber).toBe('SF1000000012345');
  });

  it('detects cross-image duplicate tracking numbers across a batch', () => {
    const dupMap = findDuplicateNumberMap([
      { id: 'img1', finalNumber: 'SF1000000012345' },
      { id: 'img2', finalNumber: '75800000123456' },
      { id: 'img3', finalNumber: 'sf 1000000012345' },
      { id: 'img4', finalNumber: '' },
    ]);
    expect(dupMap.size).toBe(1);
    expect(dupMap.get('SF1000000012345')).toEqual(['img1', 'img3']);
  });
});
