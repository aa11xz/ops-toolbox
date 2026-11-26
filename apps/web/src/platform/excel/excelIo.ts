import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';

export interface ParsedWorkbook {
  sheetNames: string[];
  sheets: Record<string, string[][]>;
}

export type CellValue = string | number | null | undefined;

export interface StyledSheetSpec {
  name: string;
  headers: string[];
  rows: CellValue[][];
  isLarge?: boolean;
  highlightConclusionCol?: boolean;
  headerFills?: string[]; // Optional per-column ARGB hex (e.g. 'FFD9D9D9', 'FFFFF2CC')
  headerFontColor?: string;
}

/**
 * Safely convert any cell value to a trimmed string; null/undefined/NaN become ''.
 */
export function cleanStr(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' && Number.isNaN(val)) return '';
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())} ${pad(val.getHours())}:${pad(val.getMinutes())}:${pad(val.getSeconds())}`;
  }
  const s = String(val).trim();
  if (s.toLowerCase() === 'nan') return '';
  return s;
}

/**
 * Normalize merge keys (e.g., waybill/order numbers) without fuzzy matching:
 * strips full-width spaces, trims, and strips trailing '.0' on pure integer strings.
 */
export function keyOf(val: unknown): string {
  let key = cleanStr(val).replace(/\u3000/g, '').trim();
  if (key.endsWith('.0') && /^\d+$/.test(key.slice(0, -2))) {
    key = key.slice(0, -2);
  }
  return key;
}

export function parseMoney(val: unknown): number {
  const s = cleanStr(val);
  if (!s || s === '-') return 0;
  const parsed = Number(s.replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function joinUnique(values: Iterable<unknown>, sep = ' / ', ignoreDash = true): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of values) {
    const s = cleanStr(item);
    if (!s) continue;
    if (ignoreDash && s === '-') continue;
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out.join(sep);
}

/**
 * Read an Excel file preserving long numeric IDs (19-digit orders/waybills) as exact text.
 */
export function readWorkbookSheets(buffer: ArrayBuffer): ParsedWorkbook {
  const wb = XLSX.read(buffer, {
    type: 'array',
    cellText: true,
    cellDates: false,
    raw: false,
  });
  const sheets: Record<string, string[][]> = {};
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref']) {
      sheets[name] = [];
      continue;
    }
    const range = XLSX.utils.decode_range(ws['!ref']);
    const grid: string[][] = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row: string[] = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = ws[addr];
        if (!cell) {
          row.push('');
          continue;
        }
        if (cell.t === 's') {
          row.push(cleanStr(cell.v));
        } else if (cell.t === 'n') {
          // Prefer formatted text w for long integers unless scientific notation appears
          const w = cell.w ? String(cell.w).trim() : '';
          if (w && !/[eE][+-]?\d+/.test(w)) {
            row.push(cleanStr(w));
          } else {
            row.push(cleanStr(cell.v));
          }
        } else {
          row.push(cleanStr(cell.w ?? cell.v));
        }
      }
      grid.push(row);
    }
    sheets[name] = grid;
  }
  return { sheetNames: [...wb.SheetNames], sheets };
}

function displayWidth(str: string): number {
  let width = 0;
  for (let i = 0; i < Math.min(str.length, 45); i++) {
    width += str.charCodeAt(i) > 127 ? 2 : 1;
  }
  return width;
}

function colLetter(colNumber: number): string {
  let num = colNumber;
  let letters = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters || 'A';
}

/**
 * Write a styled .xlsx workbook into an ArrayBuffer using ExcelJS.
 * Automatically switches to fast mode for large sheets (>3000 rows or isLarge=true).
 */
export async function writeStyledWorkbook(specs: StyledSheetSpec[]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
    left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
    bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
    right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  };

  for (const spec of specs) {
    const safeName = spec.name.slice(0, 31) || 'Sheet';
    const ws = wb.addWorksheet(safeName, {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    const headers = spec.headers;
    const isLarge = spec.isLarge ?? spec.rows.length > 3000;

    // Header row
    const headerRow = ws.addRow(headers);
    headerRow.height = 24;
    const defaultHeaderFill = 'FF1F4E78';
    const defaultFontColor = spec.headerFontColor ?? (spec.headerFills ? 'FF0F172A' : 'FFFFFFFF');

    headerRow.eachCell((cell, colNumber) => {
      const fillHex = spec.headerFills?.[colNumber - 1] ?? defaultHeaderFill;
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: fillHex },
      };
      cell.font = {
        name: '微软雅黑',
        size: 10,
        bold: true,
        color: { argb: defaultFontColor },
      };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = thinBorder;
    });

    const conclusionIdx =
      spec.highlightConclusionCol ? headers.indexOf('比对结论') : -1;

    // Data rows
    for (const rowVals of spec.rows) {
      const row = ws.addRow(rowVals.map((v) => (v === undefined ? '' : v)));
      if (!isLarge) {
        let rowFillArgb: string | null = null;
        if (conclusionIdx >= 0) {
          const val = cleanStr(rowVals[conclusionIdx]);
          if (val.startsWith('异常：') || val.startsWith('反向差异：')) {
            rowFillArgb = 'FFFCE4D6';
          } else if (val.startsWith('关注：')) {
            rowFillArgb = 'FFFFF2CC';
          } else if (val.startsWith('正常：')) {
            rowFillArgb = 'FFE2EFDA';
          }
        }
        row.eachCell({ includeEmpty: true }, (cell) => {
          cell.font = { name: '微软雅黑', size: 10 };
          cell.border = thinBorder;
          if (rowFillArgb) {
            cell.fill = {
              type: 'pattern',
              pattern: 'solid',
              fgColor: { argb: rowFillArgb },
            };
          }
        });
      }
    }

    if (headers.length > 0) {
      ws.autoFilter = `A1:${colLetter(headers.length)}${Math.max(1, spec.rows.length + 1)}`;
    }

    // Adaptive column widths from header + first 100 rows
    const sampleRows = spec.rows.slice(0, 100);
    for (let c = 0; c < headers.length; c++) {
      let maxLen = displayWidth(headers[c] ?? '');
      for (const r of sampleRows) {
        const w = displayWidth(cleanStr(r[c]));
        if (w > maxLen) maxLen = w;
      }
      ws.getColumn(c + 1).width = Math.min(Math.max(maxLen + 3, 12), 44);
    }
  }

  const out = await wb.xlsx.writeBuffer();
  if (out instanceof ArrayBuffer) return out;
  const u8 = out as Uint8Array;
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}

export async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function safeFilename(value: string, fallback = '未命名'): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim()
    .replace(/\.+$/, '');
  return (cleaned || fallback).slice(0, 120);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
