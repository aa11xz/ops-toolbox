import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { safeFilename } from '../../../platform/excel/excelIo';

export type ImageOutputMode = 'merged' | 'separate';
export type ImagePageSizeMode = 'original' | 'a4';

export interface ImageItemInput {
  name: string;
  mime: 'image/png' | 'image/jpeg';
  bytes: Uint8Array;
}

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const A4_MARGIN = 24;

async function appendImagePage(
  pdfDoc: PDFDocument,
  item: ImageItemInput,
  sizeMode: ImagePageSizeMode,
): Promise<void> {
  const embedded =
    item.mime === 'image/png'
      ? await pdfDoc.embedPng(item.bytes)
      : await pdfDoc.embedJpg(item.bytes);

  const imgW = embedded.width;
  const imgH = embedded.height;

  if (sizeMode === 'original') {
    const page = pdfDoc.addPage([imgW, imgH]);
    page.drawImage(embedded, { x: 0, y: 0, width: imgW, height: imgH });
    return;
  }

  const page = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  const maxW = A4_WIDTH - A4_MARGIN * 2;
  const maxH = A4_HEIGHT - A4_MARGIN * 2;
  const scale = Math.min(maxW / imgW, maxH / imgH, 1);
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const x = (A4_WIDTH - drawW) / 2;
  const y = (A4_HEIGHT - drawH) / 2;
  page.drawImage(embedded, { x, y, width: drawW, height: drawH });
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
}> {
  if (items.length === 0) {
    throw new Error('没有可转换的图片');
  }

  if (options.mode === 'merged') {
    const doc = await PDFDocument.create();
    for (const item of items) {
      await appendImagePage(doc, item, options.sizeMode);
    }
    const bytes = await doc.save();
    const rawName = (options.mergedFilename || 'merged.pdf').trim();
    const filename = rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;
    return {
      buffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      filename,
      mime: 'application/pdf',
    };
  }

  const zip = new JSZip();
  const used = new Set<string>();
  for (const item of items) {
    const doc = await PDFDocument.create();
    await appendImagePage(doc, item, options.sizeMode);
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
  };
}
