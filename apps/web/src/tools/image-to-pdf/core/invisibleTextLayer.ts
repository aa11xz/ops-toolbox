import {
  beginText,
  endText,
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  PDFPage,
  PDFRef,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  setFontAndSize,
  setTextRenderingMode,
  TextRenderingMode,
} from 'pdf-lib';
import type { OcrTextRow } from '../../../platform/ocr/types';

export interface PageTextLayerInput {
  page: PDFPage;
  rows: OcrTextRow[];
  /** Pixel dimensions of the image coordinate system used by row bboxes. */
  ocrWidth: number;
  ocrHeight: number;
  /** Target image rectangle in PDF page coordinates (origin bottom-left). */
  drawRect: { x: number; y: number; width: number; height: number };
}

const OCR_FONT_KEY = 'F_OCR';

function toHex4(code: number): string {
  return code.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Filter a string to BMP characters (U+0020..U+FFFF) representable as 2-byte Identity-H CIDs.
 */
function sanitizeToBmp(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x20 && code <= 0xffff && (code < 0xd800 || code > 0xdfff)) {
      out += text[i];
    }
  }
  return out;
}

function encodeUtf16BeHex(text: string): string {
  let hex = '';
  for (let i = 0; i < text.length; i++) {
    hex += toHex4(text.charCodeAt(i));
  }
  return hex;
}

/**
 * Estimate nominal text width in em units matching our CIDFont /DW 1000 & ASCII /W 500 metrics.
 */
function estimateEmUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    units += code >= 0x20 && code <= 0x7e ? 0.5 : 1.0;
  }
  return Math.max(0.5, units);
}

/**
 * Build an ISO 32000-1 compliant ToUnicode CMap with <=100-entry beginbfchar chunks.
 * Guarantees accurate Chinese/English copy-paste & Ctrl+F search in PDF.js, Chrome PDFium,
 * Adobe Acrobat, WPS, and macOS Preview without bundling a multi-MB CJK TTF font.
 */
function buildToUnicodeCMap(usedCodes: number[]): string {
  const uniqueSorted = Array.from(new Set(usedCodes)).sort((a, b) => a - b);
  const lines: string[] = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /OpsToolbox-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ];

  const chunkSize = 100;
  for (let i = 0; i < uniqueSorted.length; i += chunkSize) {
    const chunk = uniqueSorted.slice(i, i + chunkSize);
    lines.push(`${chunk.length} beginbfchar`);
    for (const code of chunk) {
      const hex = toHex4(code);
      lines.push(`<${hex}> <${hex}>`);
    }
    lines.push('endbfchar');
  }

  lines.push(
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  );
  return lines.join('\n');
}

function registerInvisibleCjkFont(pdfDoc: PDFDocument, usedCodes: number[]): PDFRef {
  const ctx = pdfDoc.context;

  const cmapText = buildToUnicodeCMap(usedCodes);
  const toUnicodeStream = ctx.flateStream(cmapText);
  const toUnicodeRef = ctx.register(toUnicodeStream);

  const fontDescriptor = ctx.obj({
    Type: 'FontDescriptor',
    FontName: 'STSong-Light',
    Flags: 4,
    FontBBox: [0, -200, 1000, 880],
    ItalicAngle: 0,
    Ascent: 880,
    Descent: -200,
    CapHeight: 750,
    StemV: 80,
  });
  const fontDescriptorRef = ctx.register(fontDescriptor);

  // /W [ 32 126 500 ] gives ASCII half-width (0.5 em) and /DW 1000 gives CJK full-width (1.0 em)
  const widthsArray = PDFArray.withContext(ctx);
  widthsArray.push(PDFNumber.of(32));
  widthsArray.push(PDFNumber.of(126));
  widthsArray.push(PDFNumber.of(500));

  const cidSystemInfo = ctx.obj({
    Registry: PDFString.of('Adobe'),
    Ordering: PDFString.of('Identity'),
    Supplement: 0,
  });

  const cidFont = ctx.obj({
    Type: 'Font',
    Subtype: 'CIDFontType0',
    BaseFont: 'STSong-Light',
    CIDSystemInfo: cidSystemInfo,
    FontDescriptor: fontDescriptorRef,
    DW: 1000,
    W: widthsArray,
  });
  const cidFontRef = ctx.register(cidFont);

  const descendantFonts = PDFArray.withContext(ctx);
  descendantFonts.push(cidFontRef);

  const type0Font = ctx.obj({
    Type: 'Font',
    Subtype: 'Type0',
    BaseFont: 'STSong-Light',
    Encoding: 'Identity-H',
    DescendantFonts: descendantFonts,
    ToUnicode: toUnicodeRef,
  });

  return ctx.register(type0Font);
}

/**
 * Attach invisible, pixel-aligned, searchable Unicode Chinese/English text layers
 * onto all pages of a PDFDocument using a single shared lightweight Type0 CIDFont.
 */
export function applyInvisibleTextLayers(
  pdfDoc: PDFDocument,
  pageLayers: PageTextLayerInput[],
): number {
  const usedCodes: number[] = [];
  const sanitizedPages = pageLayers.map((layer) => {
    const cleanRows = layer.rows
      .map((row) => ({
        text: sanitizeToBmp(row.text.trim()),
        bbox: row.bbox,
      }))
      .filter((r) => r.text.length > 0);
    for (const r of cleanRows) {
      for (let i = 0; i < r.text.length; i++) {
        usedCodes.push(r.text.charCodeAt(i));
      }
    }
    return { layer, cleanRows };
  });

  if (usedCodes.length === 0) return 0;

  const fontRef = registerInvisibleCjkFont(pdfDoc, usedCodes);
  const fontName = PDFName.of(OCR_FONT_KEY);
  let totalInserted = 0;

  for (const { layer, cleanRows } of sanitizedPages) {
    if (cleanRows.length === 0 || layer.ocrWidth <= 0 || layer.ocrHeight <= 0) continue;

    layer.page.node.setFontDictionary(fontName, fontRef);

    const sx = layer.drawRect.width / layer.ocrWidth;
    const sy = layer.drawRect.height / layer.ocrHeight;
    const ops: PDFOperator[] = [
      pushGraphicsState(),
      beginText(),
      setTextRenderingMode(TextRenderingMode.Invisible),
    ];

    for (const row of cleanRows) {
      const [bx0, by0, bx1, by1] = row.bbox;
      const pdfX = layer.drawRect.x + Math.max(0, bx0) * sx;
      const pdfBoxW = Math.max(4, (bx1 - bx0) * sx);
      const pdfBoxH = Math.max(4, (by1 - by0) * sy);
      // PDF y-axis points upward; place baseline near bottom of detected line box
      const pdfY = Math.max(
        layer.drawRect.y,
        layer.drawRect.y + layer.drawRect.height - by1 * sy + pdfBoxH * 0.14,
      );

      const fontSize = Math.max(4, Math.min(72, pdfBoxH * 0.88));
      const nominalW = estimateEmUnits(row.text) * fontSize;
      // Horizontal scaling aligns the invisible selection highlight to match printed text width
      const tz = Math.max(25, Math.min(300, (pdfBoxW / nominalW) * 100));
      const hex = encodeUtf16BeHex(row.text);

      ops.push(
        setFontAndSize(OCR_FONT_KEY, Number(fontSize.toFixed(2))),
        PDFOperator.of(PDFOperatorNames.SetTextHorizontalScaling, [
          PDFNumber.of(Number(tz.toFixed(1))),
        ]),
        PDFOperator.of(PDFOperatorNames.SetTextMatrix, [
          PDFNumber.of(1),
          PDFNumber.of(0),
          PDFNumber.of(0),
          PDFNumber.of(1),
          PDFNumber.of(Number(pdfX.toFixed(2))),
          PDFNumber.of(Number(pdfY.toFixed(2))),
        ]),
        PDFOperator.of(PDFOperatorNames.ShowText, [PDFHexString.of(hex)]),
      );
      totalInserted++;
    }

    ops.push(endText(), popGraphicsState());
    layer.page.pushOperators(...ops);
  }

  return totalInserted;
}
