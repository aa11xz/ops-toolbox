import * as ort from 'onnxruntime-web/wasm';
import { decodeCtcGreedy, parseOcrDictionary } from './ctcDecode';
import { extractDbNetBoxes } from './dbnetPostprocess';
import { buildDetTensorData, buildRecTensorData, cropRgba } from './imagePreprocess';
import {
  fetchAssetWithCache,
  normalizeBaseUrl,
  OCR_MODEL_CACHE_NAME,
} from './modelCacheStore';
import type { ModelLoadProgress, OcrRecProfile, OcrTextRow, RgbaImage } from './types';

export { OCR_MODEL_CACHE_NAME };
const REC_TARGET_HEIGHT = 48;

const PROFILE_FILES: Record<
  OcrRecProfile,
  { recRelPath: string; dictRelPath: string; label: string; sizeText: string }
> = {
  en_waybill: {
    recRelPath: 'models/rec.onnx',
    dictRelPath: 'models/en_dict.txt',
    label: '单号英数识别模型',
    sizeText: '约 7.5 MB',
  },
  ch_general: {
    recRelPath: 'models/ch_rec.onnx',
    dictRelPath: 'models/ch_dict.txt',
    label: '中文全字符识别模型',
    sizeText: '约 10.4 MB',
  },
};

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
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
  private wasmBlobUrls: string[] = [];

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
    const normalizedBase = normalizeBaseUrl(baseUrl);
    const spec = PROFILE_FILES[this.profile];

    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';

    onProgress?.({
      status: 'downloading',
      percent: 3,
      message: `正在检查本机缓存并加载${spec.label}与 AI 运行库...`,
    });

    // Download ALL needed assets (WASM runtime + det + rec + dict) IN PARALLEL and lock into Cache Storage!
    const assetsToFetch = [
      { key: 'ortWasm', relPath: 'wasm/ort-wasm-simd-threaded.wasm', estimate: 14_848_852 },
      { key: 'ortMjs', relPath: 'wasm/ort-wasm-simd-threaded.mjs', estimate: 24_738 },
      { key: 'det', relPath: 'models/det.onnx', estimate: 4_745_517 },
      { key: 'rec', relPath: spec.recRelPath, estimate: this.profile === 'ch_general' ? 10_857_958 : 7_830_888 },
      { key: 'dict', relPath: spec.dictRelPath, estimate: this.profile === 'ch_general' ? 26_000 : 1_416 },
    ] as const;

    const progressMap = new Map<string, { loaded: number; total: number; fromCache: boolean }>();
    for (const a of assetsToFetch) {
      progressMap.set(a.key, { loaded: 0, total: a.estimate, fromCache: true });
    }

    const startTime = performance.now();
    let lastReportTime = 0;

    const emitAggregateProgress = (force = false) => {
      const now = performance.now();
      if (!force && now - lastReportTime < 180) return;
      lastReportTime = now;

      let totalLoaded = 0;
      let totalExpected = 0;
      let networkLoaded = 0;
      let anyFromNetwork = false;

      for (const entry of progressMap.values()) {
        totalLoaded += entry.loaded;
        totalExpected += Math.max(entry.total, entry.loaded);
        if (!entry.fromCache) {
          anyFromNetwork = true;
          networkLoaded += entry.loaded;
        }
      }

      const ratio = totalExpected > 0 ? Math.min(1, totalLoaded / totalExpected) : 0;
      const pct = Math.max(5, Math.min(82, Math.round(5 + ratio * 77)));
      const elapsedSec = Math.max(0.2, (now - startTime) / 1000);
      const speedText = anyFromNetwork ? formatSpeed(networkLoaded / elapsedSec) : '';

      const message = anyFromNetwork
        ? `首次并行下载本地 AI 模型与运行库：${formatMb(totalLoaded)} / ${formatMb(totalExpected)}${speedText ? ` · ${speedText}` : ''}（下完后永久缓存本机，关浏览器不丢失）`
        : `正在从本机浏览器持久缓存极速加载${spec.label}...`;

      onProgress?.({ status: 'downloading', percent: pct, message });
    };

    const [ortWasmRes, ortMjsRes, detRes, recRes, dictRes] = await Promise.all(
      assetsToFetch.map((item) =>
        fetchAssetWithCache(item.relPath, normalizedBase, {
          retries: 2,
          onProgress: (loaded, total, fromCache) => {
            progressMap.set(item.key, { loaded, total, fromCache });
            emitAggregateProgress();
          },
        }),
      ),
    );
    emitAggregateProgress(true);

    // Inject permanently cached WASM + MJS via local Blob URLs so GitHub Pages' 10-min HTTP cache never re-fetches!
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      for (const old of this.wasmBlobUrls) {
        try {
          URL.revokeObjectURL(old);
        } catch {
          // ignore
        }
      }
      const wasmUrl = URL.createObjectURL(
        new Blob([ortWasmRes.buffer], { type: 'application/wasm' }),
      );
      const mjsUrl = URL.createObjectURL(
        new Blob([ortMjsRes.buffer], { type: 'text/javascript' }),
      );
      this.wasmBlobUrls = [wasmUrl, mjsUrl];
      ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
    } else {
      ort.env.wasm.wasmPaths = `${normalizedBase}wasm/`;
    }

    const dictText = new TextDecoder('utf-8').decode(dictRes.buffer);
    this.charset = parseOcrDictionary(dictText);

    onProgress?.({
      status: 'downloading',
      percent: 88,
      message: '正在本机浏览器初始化推理会话（无需联网）...',
    });

    const sessionOptions: ort.InferenceSession.SessionOptions = {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    };

    this.detSession = await ort.InferenceSession.create(
      new Uint8Array(detRes.buffer),
      sessionOptions,
    );
    this.recSession = await ort.InferenceSession.create(
      new Uint8Array(recRes.buffer),
      sessionOptions,
    );

    const allCached =
      ortWasmRes.fromCache && detRes.fromCache && recRes.fromCache;

    onProgress?.({
      status: 'ready',
      percent: 100,
      message: allCached
        ? `本地${spec.label}已从本机缓存秒速就绪（0 流量）`
        : `本地${spec.label}已下载并永久缓存至本机浏览器`,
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
