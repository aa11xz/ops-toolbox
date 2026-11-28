import * as ort from 'onnxruntime-web/wasm';
import { decodeCtcGreedy, parseOcrDictionary } from './ctcDecode';
import { extractDbNetBoxes } from './dbnetPostprocess';
import { buildDetTensorData, buildRecTensorData, cropRgba } from './imagePreprocess';
import type { ModelLoadProgress, OcrRecProfile, OcrTextRow, RgbaImage } from './types';

export const OCR_MODEL_CACHE_NAME = 'ops-toolbox-ocr-models-v1';
const REC_TARGET_HEIGHT = 48;

const PROFILE_FILES: Record<
  OcrRecProfile,
  { recFile: string; dictFile: string; label: string; sizeText: string }
> = {
  en_waybill: {
    recFile: 'rec.onnx',
    dictFile: 'en_dict.txt',
    label: '单号英数识别模型',
    sizeText: '约 7.5 MB',
  },
  ch_general: {
    recFile: 'ch_rec.onnx',
    dictFile: 'ch_dict.txt',
    label: '中文全字符识别模型',
    sizeText: '约 10.4 MB',
  },
};

async function fetchWithCache(
  url: string,
  onChunk?: (loadedBytes: number, totalBytes: number) => void,
): Promise<ArrayBuffer> {
  const hasCacheApi = typeof caches !== 'undefined';

  if (hasCacheApi) {
    try {
      const cache = await caches.open(OCR_MODEL_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        const buf = await cached.arrayBuffer();
        if (buf.byteLength > 0) {
          onChunk?.(buf.byteLength, buf.byteLength);
          return buf;
        }
      }
    } catch {
      // Cache Storage may be unavailable in strict private mode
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
      const cache = await caches.open(OCR_MODEL_CACHE_NAME);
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

export interface DetectRecognizeOptions {
  detMaxSide?: number;
  maxBoxes?: number;
  minConfidence?: number;
  maxRecWidth?: number;
  onBoxProgress?: (done: number, total: number) => void;
}

export class BrowserOnnxOcrEngine {
  private readonly profile: OcrRecProfile;
  private detSession: ort.InferenceSession | null = null;
  private recSession: ort.InferenceSession | null = null;
  private charset: string[] = [];
  private initPromise: Promise<void> | null = null;

  constructor(profile: OcrRecProfile = 'en_waybill') {
    this.profile = profile;
  }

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
    const spec = PROFILE_FILES[this.profile];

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
    const recUrl = `${normalizedBase}models/${spec.recFile}`;
    const dictUrl = `${normalizedBase}models/${spec.dictFile}`;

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
        message: `正在加载本地${spec.label}（${spec.sizeText}，之后自动缓存本机）...`,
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
      message: `本地${spec.label}已就绪（已缓存至本机浏览器）`,
    });
  }

  async detectAndRecognize(
    img: RgbaImage,
    options: DetectRecognizeOptions = {},
  ): Promise<OcrTextRow[]> {
    if (!this.detSession || !this.recSession) {
      throw new Error('本地 AI 模型尚未初始化');
    }

    const detMaxSide = options.detMaxSide ?? 960;
    const maxBoxes = options.maxBoxes ?? (this.profile === 'ch_general' ? 140 : 42);
    const minConfidence = options.minConfidence ?? 0.35;
    const maxRecWidth = options.maxRecWidth ?? (this.profile === 'ch_general' ? 960 : 640);

    const detInput = buildDetTensorData(img, detMaxSide);
    const detInputName = this.detSession.inputNames[0];
    const detOutputName = this.detSession.outputNames[0];
    const detTensor = new ort.Tensor('float32', detInput.data, [
      1,
      3,
      detInput.height,
      detInput.width,
    ]);

    const detResults = await this.detSession.run({ [detInputName]: detTensor });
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
      { maxBoxes },
    );

    const rows: OcrTextRow[] = [];
    const recInputName = this.recSession.inputNames[0];
    const recOutputName = this.recSession.outputNames[0];
    const totalBoxes = detectedBoxes.length;

    for (let i = 0; i < totalBoxes; i++) {
      const box = detectedBoxes[i];
      const crop = cropRgba(img, box.bbox);
      if (!crop) continue;

      const recInput = buildRecTensorData(crop, REC_TARGET_HEIGHT, maxRecWidth);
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
      if (seqLen > 0 && numClasses > 0) {
        const decoded = decodeCtcGreedy(
          outTensor.data as Float32Array,
          seqLen,
          numClasses,
          this.charset,
        );
        if (decoded.text && decoded.confidence >= minConfidence) {
          rows.push({
            text: decoded.text,
            bbox: box.bbox,
            confidence: decoded.confidence,
          });
        }
      }
      options.onBoxProgress?.(i + 1, totalBoxes);
    }

    return rows;
  }
}
