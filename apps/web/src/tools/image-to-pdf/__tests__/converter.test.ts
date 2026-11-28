import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { convertImagesToPdfOutput } from '../core/converter';

// Minimal valid 1x1 transparent PNG
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe('Image to PDF Converter & Searchable Chinese Text Layer', () => {
  it('merges multiple PNG images into a valid multi-page PDF', async () => {
    const out = await convertImagesToPdfOutput(
      [
        { name: 'img1.png', mime: 'image/png', bytes: TINY_PNG },
        { name: 'img2.png', mime: 'image/png', bytes: TINY_PNG },
      ],
      { mode: 'merged', sizeMode: 'a4', mergedFilename: 'test_out' },
    );
    expect(out.filename).toBe('test_out.pdf');
    expect(out.mime).toBe('application/pdf');
    expect(out.totalTextLines).toBe(0);

    const loaded = await PDFDocument.load(out.buffer);
    expect(loaded.getPageCount()).toBe(2);
    const { width, height } = loaded.getPage(0).getSize();
    expect(Math.round(width)).toBe(595);
    expect(Math.round(height)).toBe(842);
  });

  it('exports separate PDFs inside a ZIP archive', async () => {
    const out = await convertImagesToPdfOutput(
      [
        { name: 'same.png', mime: 'image/png', bytes: TINY_PNG },
        { name: 'same.png', mime: 'image/png', bytes: TINY_PNG },
      ],
      { mode: 'separate', sizeMode: 'original' },
    );
    expect(out.mime).toBe('application/zip');
    expect(out.buffer.byteLength).toBeGreaterThan(100);
  });

  it('embeds searchable, extractable Chinese + English invisible text layer verified by pdfjs-dist', async () => {
    const out = await convertImagesToPdfOutput(
      [
        {
          name: 'doc_cn.png',
          mime: 'image/png',
          bytes: TINY_PNG,
          ocrWidth: 900,
          ocrHeight: 320,
          ocrRows: [
            { text: '轻舟办公台中文可搜索PDF测试', bbox: [50, 60, 620, 110], confidence: 0.98 },
            { text: '发货清单 合计金额128.50元', bbox: [50, 170, 560, 220], confidence: 0.96 },
          ],
        },
      ],
      { mode: 'merged', sizeMode: 'a4', mergedFilename: 'searchable_cn' },
    );

    expect(out.totalTextLines).toBe(2);

    // Round-trip verify with pdfjs-dist (the actual PDF text extractor & Firefox/web PDF viewer engine)
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(out.buffer),
      useSystemFonts: true,
      disableFontFace: true,
    });
    const pdf = await loadingTask.promise;
    const page = await pdf.getPage(1);
    const textContent = await page.getTextContent();
    const extracted = textContent.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ');

    expect(extracted).toContain('轻舟办公台中文可搜索PDF测试');
    expect(extracted).toContain('发货清单 合计金额128.50元');
    await pdf.destroy();
  });
});
