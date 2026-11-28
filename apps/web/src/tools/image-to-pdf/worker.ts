import type { TaskProgressEvent } from '../../platform/execution/types';
import { BrowserOnnxOcrEngine } from '../../platform/ocr/onnxOcrEngine';
import type { OcrTextRow } from '../../platform/ocr/types';
import {
  convertImagesToPdfOutput,
  type ImageItemInput,
  type ImageOutputMode,
  type ImagePageSizeMode,
} from './core/converter';

export interface ImageWorkerItemPayload {
  name: string;
  mime: 'image/png' | 'image/jpeg';
  bytes: Uint8Array;
  /** Optional working RGBA pixel buffer used only when enableOcr is true. */
  ocrBuffer?: ArrayBuffer;
  ocrWidth?: number;
  ocrHeight?: number;
}

export interface ImageToPdfWorkerRequest {
  items: ImageWorkerItemPayload[];
  mode: ImageOutputMode;
  sizeMode: ImagePageSizeMode;
  mergedFilename: string;
  enableOcr: boolean;
  baseUrl: string;
}

export interface ImageToPdfWorkerResult {
  buffer: ArrayBuffer;
  filename: string;
  mime: string;
  totalTextLines: number;
  pagePreviews: Array<{ name: string; lineCount: number; sampleText: string }>;
}

const workerScope = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((e: MessageEvent<{ requestId: string; payload: ImageToPdfWorkerRequest }>) => void) | null;
};

const chineseOcrEngine = new BrowserOnnxOcrEngine('ch_general');

function postProgress(requestId: string, event: TaskProgressEvent) {
  workerScope.postMessage({ type: 'progress', requestId, event });
}

workerScope.onmessage = async (
  e: MessageEvent<{ requestId: string; payload: ImageToPdfWorkerRequest }>,
) => {
  const { requestId, payload } = e.data;
  try {
    const itemsForPdf: ImageItemInput[] = [];
    const pagePreviews: Array<{ name: string; lineCount: number; sampleText: string }> = [];

    if (payload.enableOcr) {
      await chineseOcrEngine.ensureLoaded(payload.baseUrl, (mEvent) => {
        postProgress(requestId, {
          phase: 'reading',
          percent: Math.max(5, Math.min(35, Math.round(mEvent.percent * 0.35))),
          message: mEvent.message,
        });
      });

      const total = payload.items.length;
      for (let i = 0; i < total; i++) {
        const item = payload.items[i];
        let ocrRows: OcrTextRow[] = [];
        const basePct = 35 + Math.round((i / total) * 52);

        postProgress(requestId, {
          phase: 'processing',
          percent: basePct,
          message: `正在本地识别第 ${i + 1} / ${total} 页中文文字：${item.name}...`,
        });

        if (item.ocrBuffer && item.ocrWidth && item.ocrHeight) {
          ocrRows = await chineseOcrEngine.detectAndRecognize(
            {
              data: new Uint8ClampedArray(item.ocrBuffer),
              width: item.ocrWidth,
              height: item.ocrHeight,
            },
            {
              detMaxSide: 1280,
              maxBoxes: 140,
              minConfidence: 0.35,
              maxRecWidth: 960,
            },
          );
        }

        itemsForPdf.push({
          name: item.name,
          mime: item.mime,
          bytes: item.bytes,
          ocrRows,
          ocrWidth: item.ocrWidth,
          ocrHeight: item.ocrHeight,
        });

        pagePreviews.push({
          name: item.name,
          lineCount: ocrRows.length,
          sampleText: ocrRows
            .slice(0, 6)
            .map((r) => r.text)
            .join(' ｜ '),
        });
      }
    } else {
      for (const item of payload.items) {
        itemsForPdf.push({
          name: item.name,
          mime: item.mime,
          bytes: item.bytes,
        });
      }
    }

    postProgress(requestId, {
      phase: 'exporting',
      percent: 90,
      message: payload.enableOcr
        ? `正在写入隐形中文文字层并合成 ${itemsForPdf.length} 页可搜索 PDF...`
        : `正在合成 ${itemsForPdf.length} 张图片为 PDF...`,
    });

    const out = await convertImagesToPdfOutput(itemsForPdf, {
      mode: payload.mode,
      sizeMode: payload.sizeMode,
      mergedFilename: payload.mergedFilename,
    });

    const result: ImageToPdfWorkerResult = {
      ...out,
      pagePreviews,
    };

    workerScope.postMessage({ type: 'result', requestId, data: result }, [result.buffer]);
  } catch (err) {
    workerScope.postMessage({
      type: 'error',
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
