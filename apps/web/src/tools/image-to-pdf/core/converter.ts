import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { safeFilename } from '../../../platform/excel/excelIo';
import type { OcrTextRow } from '../../../platform/ocr/types';
import { applyInvisibleTextLayers, type PageTextLayerInput } from './invisibleTextLayer';

export type ImageOutputMode = 'merged' | 'separate';
export type ImagePageSizeMode = 'original' | 'a4';

export interface ImageItemInput {
  name: string;
  mime: 'image/png' | 'image/jpeg';
  bytes: Uint8Array;
  ocrRows?: OcrTextRow[];
  ocrWidth?: number;
  ocrHeight?: number;
}

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const A4_MARGIN = 24;

async function appendImagePage(
  pdfDoc: PDFDocument,
  item: ImageItemInput,
  sizeMode: ImagePageSizeMode,
): Promise<PageTextLayerInput | null> {
  const embedded =
    item.mime === 'image/png'
      ? await pdfDoc.embedPng(item.bytes)
      : await pdfDoc.embedJpg(item.bytes);

  const imgW = embedded.width;
  const imgH = embedded.height;

  let page;
  let drawRect: { x: number; y: number; width: number; height: number };

  if (sizeMode === 'original') {
    page = pdfDoc.addPage([imgW, imgH]);
    drawRect = { x: 0, y: 0, width: imgW, height: imgH };
    page.drawImage(embedded, drawRect);
  } else {
    page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
    const maxW = A4_WIDTH - A4_MARGIN * 2;
    const maxH = A4_HEIGHT - A4_MARGIN * 2;
    const scale = Math.min(maxW / imgW, maxH / imgH, 1);
    const drawW = imgW * scale;
    const drawH = imgH * scale;
    const x = (A4_WIDTH - drawW) / 2;
    const y = (A4_HEIGHT - drawH) / 2;
    drawRect = { x, y, width: drawW, height: drawH };
    page.drawImage(embedded, drawRect);
  }

  if (item.ocrRows && item.ocrRows.length > 0) {
    return {
      page,
      rows: item.ocrRows,
      ocrWidth: item.ocrWidth ?? imgW,
      ocrHeight: item.ocrHeight ?? imgH,
      drawRect,
    };
  }
  return null;
}

export async function convertImagesToPdfOutput(
  items: ImageItemInput[],
  options: {
    mode: ImageOutputMode;
    sizeMode: ImagePageSizeMode;
    mergedFilename?: string;
  },
): Promise<{
  buffer: ArrayBuffer;
  filename: string;
  mime: string;
  totalTextLines: number;
}> {
  if (items.length === 0) {
    throw new Error('没有可转换的图片');
  }

  if (options.mode === 'merged') {
    const doc = await PDFDocument.create();
    const layers: PageTextLayerInput[] = [];
    for (const item of items) {
      const layer = await appendImagePage(doc, item, options.sizeMode);
      if (layer) layers.push(layer);
    }
    const totalTextLines =
      layers.length > 0 ? applyInvisibleTextLayers(doc, layers) : 0;

    const bytes = await doc.save();
    const rawName = (options.mergedFilename || 'merged.pdf').trim();
    const filename = rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;
    return {
      buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      filename,
      mime: 'application/pdf',
      totalTextLines,
    };
  }

  const zip = new JSZip();
  const used = new Set<string>();
  let totalTextLines = 0;

  for (const item of items) {
    const doc = await PDFDocument.create();
    const layer = await appendImagePage(doc, item, options.sizeMode);
    if (layer) {
      totalTextLines += applyInvisibleTextLayers(doc, [layer]);
    }
    const bytes = await doc.save();
    const stem = safeFilename(item.name.replace(/\.[^.]+$/, ''), 'image');
    let name = stem;
    let idx = 2;
    while (used.has(name.toLowerCase())) {
      name = `${stem}_${idx++}`;
    }
    used.add(name.toLowerCase());
    zip.file(`${name}.pdf`, bytes);
  }

  const u8 = await zip.generateAsync({ type: 'uint8array' });
  return {
    buffer: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer,
    filename: `图片转PDF合集_${Date.now()}.zip`,
    mime: 'application/zip',
    totalTextLines,
  };
}
