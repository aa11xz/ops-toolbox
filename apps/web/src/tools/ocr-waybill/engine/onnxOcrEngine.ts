import * as ort from 'onnxruntime-web/wasm';
import type { OcrTextRow } from '../core/combiner';
import { decodeCtcGreedy, parseOcrDictionary } from '../core/ctcDecode';
import { extractDbNetBoxes } from '../core/dbnetPostprocess';
import {
  buildDetTensorData,
  buildRecTensorData,
  cropRgba,
  type RgbaImage,
} from './imagePreprocess';

const MODEL_CACHE_NAME = 'ops-toolbox-ocr-models-v1';
const REC_TARGET_HEIGHT = 48; // Verified empirically on en_PP-OCRv5_mobile_rec (rec.onnx)

export interface ModelLoadProgress {
  status: 'downloading' | 'ready' | 'error';
  percent: number;
  message: string;
}

async function fetchWithCache(
  url: string,
  onChunk?: (loadedBytes: number, totalBytes: number) => void,
): Promise<ArrayBuffer> {
  const hasCacheApi = typeof caches !== 'undefined';

  if (hasCacheApi) {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        const buf = await cached.arrayBuffer();
        if (buf.byteLength > 0) {
          onChunk?.(buf.byteLength, buf.byteLength);
          return buf;
        }
      }
    } catch {
      // Cache Storage may be blocked in strict private browsing; fall through to network
    }
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`模型文件加载失败 (${res.status}): ${url}`);
  }

  const contentLength = Number(res.headers.get('content-length') || '0');
  let buffer: ArrayBuffer;

  if (res.body && contentLength > 0 && onChunk) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        onChunk(received, contentLength);
      }
    }
    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    buffer = merged.buffer;
  } else {
    buffer = await res.arrayBuffer();
    onChunk?.(buffer.byteLength, buffer.byteLength);
  }

  if (hasCacheApi && buffer.byteLength > 0) {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      await cache.put(
        url,
        new Response(buffer.slice(0), {
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      );
    } catch {
      // Ignore quota / private-mode storage errors
    }
  }

  return buffer;
}

export class BrowserOnnxOcrEngine {
  private detSession: ort.InferenceSession | null = null;
  private recSession: ort.InferenceSession | null = null;
  private charset: string[] = [];
  private initPromise: Promise<void> | null = null;

  isReady(): boolean {
    return this.detSession !== null && this.recSession !== null && this.charset.length > 0;
  }

  async ensureLoaded(
    baseUrl: string,
    onProgress?: (event: ModelLoadProgress) => void,
  ): Promise<void> {
    if (this.isReady()) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.loadInternal(baseUrl, onProgress).catch((err) => {
      this.initPromise = null;
      throw err;
    });
    return this.initPromise;
  }

  private async loadInternal(
    baseUrl: string,
    onProgress?: (event: ModelLoadProgress) => void,
  ): Promise<void> {
    const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;

    // Single-threaded SIMD WASM works on GitHub Pages without COOP/COEP headers
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = `${normalizedBase}wasm/`;
    ort.env.logLevel = 'error';

    onProgress?.({
      status: 'downloading',
      percent: 5,
      message: '首次启动本地 AI 模型，正在加载文字定位模型（约 4.5 MB）...',
    });

    const detUrl = `${normalizedBase}models/det.onnx`;
    const recUrl = `${normalizedBase}models/rec.onnx`;
    const dictUrl = `${normalizedBase}models/en_dict.txt`;

    const detBuf = await fetchWithCache(detUrl, (loaded, total) => {
      const pct = total > 0 ? Math.min(35, 5 + Math.round((loaded / total) * 30)) : 20;
      onProgress?.({
        status: 'downloading',
        percent: pct,
        message: '正在加载本地文字定位模型（仅首次需要，之后离线可用）...',
      });
    });

    const recBuf = await fetchWithCache(recUrl, (loaded, total) => {
      const pct = total > 0 ? Math.min(78, 35 + Math.round((loaded / total) * 43)) : 55;
      onProgress?.({
        status: 'downloading',
        percent: pct,
        message: '正在加载本地单号识别模型（约 7.5 MB，之后自动缓存本机）...',
      });
    });

    const dictBuf = await fetchWithCache(dictUrl);
    const dictText = new TextDecoder('utf-8').decode(dictBuf);
    this.charset = parseOcrDictionary(dictText);

    onProgress?.({
      status: 'downloading',
      percent: 85,
      message: '正在本机浏览器初始化推理引擎...',
    });

    const sessionOptions: ort.InferenceSession.SessionOptions = {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    };

    this.detSession = await ort.InferenceSession.create(new Uint8Array(detBuf), sessionOptions);
    this.recSession = await ort.InferenceSession.create(new Uint8Array(recBuf), sessionOptions);

    onProgress?.({
      status: 'ready',
      percent: 100,
      message: '本地轻量化 AI 模型已就绪（已缓存至本机浏览器）',
    });
  }

  async detectAndRecognize(img: RgbaImage): Promise<OcrTextRow[]> {
    if (!this.detSession || !this.recSession) {
      throw new Error('本地 AI 模型尚未初始化');
    }

    const detInput = buildDetTensorData(img, 960);
    const detInputName = this.detSession.inputNames[0];
    const detOutputName = this.detSession.outputNames[0];
    const detTensor = new ort.Tensor('float32', detInput.data, [
      1,
      3,
      detInput.height,
      detInput.width,
    ]);

    const detFeeds: Record<string, ort.Tensor> = { [detInputName]: detTensor };
    const detResults = await this.detSession.run(detFeeds);
    const probTensor = detResults[detOutputName];
    const probData = probTensor.data as Float32Array;
    const mapH = probTensor.dims[2] ?? detInput.height;
    const mapW = probTensor.dims[3] ?? detInput.width;

    const detectedBoxes = extractDbNetBoxes(
      probData,
      mapW,
      mapH,
      img.width,
      img.height,
      { maxBoxes: 42 },
    );

    const rows: OcrTextRow[] = [];
    const recInputName = this.recSession.inputNames[0];
    const recOutputName = this.recSession.outputNames[0];

    for (const box of detectedBoxes) {
      const crop = cropRgba(img, box.bbox);
      if (!crop) continue;

      const recInput = buildRecTensorData(crop, REC_TARGET_HEIGHT, 640);
      const recTensor = new ort.Tensor('float32', recInput.data, [
        1,
        3,
        recInput.height,
        recInput.width,
      ]);

      const recResults = await this.recSession.run({ [recInputName]: recTensor });
      const outTensor = recResults[recOutputName];
      const seqLen = outTensor.dims[1] ?? 0;
      const numClasses = outTensor.dims[2] ?? this.charset.length;
      if (seqLen <= 0 || numClasses <= 0) continue;

      const decoded = decodeCtcGreedy(
        outTensor.data as Float32Array,
        seqLen,
        numClasses,
        this.charset,
      );
      if (decoded.text && decoded.confidence >= 0.35) {
        rows.push({
          text: decoded.text,
          bbox: box.bbox,
          confidence: decoded.confidence,
        });
      }
    }

    return rows;
  }
}
