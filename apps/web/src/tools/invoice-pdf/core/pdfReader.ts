import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { BoundingBox, TextItem } from './fieldCandidates';

let workerConfigured = false;
function ensurePdfWorker() {
  if (workerConfigured) return;
  if (typeof window !== 'undefined' || typeof self !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
  workerConfigured = true;
}

export class NoTextLayerError extends Error {
  constructor(filename: string) {
    super(`PDF 不存在文字层，当前版本不处理纯图片扫描 PDF：${filename}`);
    this.name = 'NoTextLayerError';
  }
}

interface RawSpan {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const INVOICE_FALLBACK_PAT = /(?:发票号码|发票编号)\s*[:：]?\s*(\d{20})/;

export async function extractPdfTextItems(
  buffer: ArrayBuffer,
  filename: string,
): Promise<TextItem[]> {
  ensurePdfWorker();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false,
  });

  const doc = await loadingTask.promise;
  try {
    const allItems: TextItem[] = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const spans: RawSpan[] = [];
      for (const raw of textContent.items) {
        if (!('str' in raw) || !raw.str || !raw.str.trim()) continue;
        const tx = raw.transform;
        const x = tx[4];
        const yBottom = tx[5];
        const height = Math.max(6, Math.abs(tx[3]) || raw.height || 10);
        const width = Math.max(1, raw.width || raw.str.length * 5);
        // Convert PDF bottom-left origin to top-left origin matching PyMuPDF
        const y1 = viewport.height - yBottom;
        const y0 = y1 - height;
        spans.push({
          text: raw.str,
          x0: x,
          y0,
          x1: x + width,
          y1,
        });
      }

      if (spans.length === 0) continue;

      // Group spans on the same visual line by center Y proximity
      spans.sort((a, b) => {
        const ya = (a.y0 + a.y1) / 2;
        const yb = (b.y0 + b.y1) / 2;
        if (Math.abs(ya - yb) > 3.5) return ya - yb;
        return a.x0 - b.x0;
      });

      const lines: RawSpan[][] = [];
      for (const sp of spans) {
        const cy = (sp.y0 + sp.y1) / 2;
        const lastLine = lines[lines.length - 1];
        if (lastLine) {
          const prevCy = (lastLine[0].y0 + lastLine[0].y1) / 2;
          if (Math.abs(cy - prevCy) <= 3.5) {
            lastLine.push(sp);
            continue;
          }
        }
        lines.push([sp]);
      }

      const pageItems: TextItem[] = [];
      for (const lineSpans of lines) {
        lineSpans.sort((a, b) => a.x0 - b.x0);
        const text = lineSpans.map((s) => s.text).join('').trim();
        if (!text) continue;
        const bbox: BoundingBox = [
          Math.round(Math.min(...lineSpans.map((s) => s.x0)) * 100) / 100,
          Math.round(Math.min(...lineSpans.map((s) => s.y0)) * 100) / 100,
          Math.round(Math.max(...lineSpans.map((s) => s.x1)) * 100) / 100,
          Math.round(Math.max(...lineSpans.map((s) => s.y1)) * 100) / 100,
        ];
        pageItems.push({ text, bbox, pageNumber: pageNum });
      }

      if (!pageItems.some((item) => INVOICE_FALLBACK_PAT.test(item.text))) {
        const plain = pageItems.map((i) => i.text).join('\n');
        const m = INVOICE_FALLBACK_PAT.exec(plain);
        if (m) {
          pageItems.push({
            text: `发票号码：${m[1]}`,
            bbox: null,
            pageNumber: pageNum,
          });
        }
      }

      allItems.push(...pageItems);
    }

    if (allItems.length === 0) {
      throw new NoTextLayerError(filename);
    }
    return allItems;
  } finally {
    await doc.destroy();
  }
}
