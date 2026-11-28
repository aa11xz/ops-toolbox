import type { RecognitionMode, RulePreset } from './schema';
import {
  combineRecognition,
  extractOcrCandidates,
  groupDistinctBarcodes,
  type BarcodeCandidate,
  type OcrCandidate,
  type RecognitionOutput,
} from './core/combiner';
import { decodeCourierBarcodes, ensureZxingReady } from './engine/barcodeDecoder';
import { cropAboveNumberStrip, type RgbaImage } from './engine/imagePreprocess';
import { BrowserOnnxOcrEngine, type ModelLoadProgress } from './engine/onnxOcrEngine';

export type WaybillWorkerRequest =
  | {
      type: 'preloadOcr';
      requestId: string;
      baseUrl: string;
    }
  | {
      type: 'recognize';
      requestId: string;
      baseUrl: string;
      image: {
        buffer: ArrayBuffer;
        width: number;
        height: number;
      };
      config: {
        mode: RecognitionMode;
        rulePreset: RulePreset;
      };
    };

export type WaybillWorkerResponse =
  | {
      type: 'modelStatus';
      event: ModelLoadProgress;
    }
  | {
      type: 'preloadDone';
      requestId: string;
      ok: boolean;
      error?: string;
    }
  | {
      type: 'result';
      requestId: string;
      output: RecognitionOutput;
      ocrWarning?: string;
    }
  | {
      type: 'error';
      requestId: string;
      error: string;
    };

const workerScope = self as unknown as {
  postMessage(message: WaybillWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WaybillWorkerRequest>) => void) | null;
};

const ocrEngine = new BrowserOnnxOcrEngine();

workerScope.onmessage = async (event: MessageEvent<WaybillWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'preloadOcr') {
    try {
      await ensureZxingReady(msg.baseUrl);
      await ocrEngine.ensureLoaded(msg.baseUrl, (progress) => {
        workerScope.postMessage({ type: 'modelStatus', event: progress });
      });
      workerScope.postMessage({ type: 'preloadDone', requestId: msg.requestId, ok: true });
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      workerScope.postMessage({
        type: 'modelStatus',
        event: { status: 'error', percent: 0, message: errorMsg },
      });
      workerScope.postMessage({
        type: 'preloadDone',
        requestId: msg.requestId,
        ok: false,
        error: errorMsg,
      });
    }
    return;
  }

  if (msg.type === 'recognize') {
    try {
      const img: RgbaImage = {
        data: new Uint8ClampedArray(msg.image.buffer),
        width: msg.image.width,
        height: msg.image.height,
      };
      const { mode, rulePreset } = msg.config;

      // Stage 1: Fast 1D courier barcode scan (excludes QR & retail EAN-13)
      const barcodes: BarcodeCandidate[] = await decodeCourierBarcodes(
        img,
        rulePreset,
        msg.baseUrl,
      );
      const { distinctValues } = groupDistinctBarcodes(barcodes);

      // Smart Cascade fast path:
      // - Exactly 1 distinct valid barcode -> accept immediately (~20ms)
      // - >=2 distinct valid barcodes -> intercept directly for user pick (一图一单)
      if (mode === 'smart_cascade' && distinctValues.length >= 1) {
        const output = combineRecognition(barcodes, [], mode, false);
        workerScope.postMessage({
          type: 'result',
          requestId: msg.requestId,
          output,
        });
        return;
      }

      // Stage 2: Lightweight browser ONNX OCR fallback (or strict dual-link cross-check)
      let ocrCandidates: OcrCandidate[] = [];
      let usedOcr = false;
      let ocrWarning: string | undefined;

      try {
        await ocrEngine.ensureLoaded(msg.baseUrl, (progress) => {
          workerScope.postMessage({ type: 'modelStatus', event: progress });
        });
        const ocrRows = await ocrEngine.detectAndRecognize(img);
        ocrCandidates = extractOcrCandidates(ocrRows, rulePreset);
        usedOcr = true;
      } catch (err) {
        ocrWarning =
          err instanceof Error
            ? `本地 AI 模型暂不可用，已降级为仅条码识别（${err.message}）`
            : '本地 AI 模型暂不可用，已降级为仅条码识别';
      }

      // Stage 3: Targeted barcode rescue right above OCR-detected number rows
      if (barcodes.length === 0 && ocrCandidates.length > 0) {
        for (const cand of ocrCandidates.slice(0, 3)) {
          if (!cand.bbox) continue;
          const strip = cropAboveNumberStrip(img, cand.bbox);
          if (!strip) continue;
          const rescued = await decodeCourierBarcodes(
            strip.crop,
            rulePreset,
            msg.baseUrl,
            {
              offsetX: strip.offsetX,
              offsetY: strip.offsetY,
              skipContrastRetry: true,
            },
          );
          if (rescued.length > 0) {
            barcodes.push(...rescued);
            break;
          }
        }
      }

      const output = combineRecognition(barcodes, ocrCandidates, mode, usedOcr);
      workerScope.postMessage({
        type: 'result',
        requestId: msg.requestId,
        output,
        ocrWarning,
      });
    } catch (err) {
      workerScope.postMessage({
        type: 'error',
        requestId: msg.requestId,
        error: err instanceof Error ? err.message : '识别线程异常',
      });
    }
  }
};
