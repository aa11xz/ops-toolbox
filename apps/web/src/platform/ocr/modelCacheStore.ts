import JSZip from 'jszip';

export const OCR_MODEL_CACHE_NAME = 'ops-toolbox-ocr-models-v1';

export interface OcrAssetDescriptor {
  relPath: string;
  fileName: string;
  label: string;
  group: 'barcode' | 'runtime' | 'waybill' | 'chinese_pdf';
  approxBytes: number;
  minBytes: number;
  contentType: string;
}

export const OCR_ASSET_CATALOG: OcrAssetDescriptor[] = [
  {
    relPath: 'wasm/zxing_reader.wasm',
    fileName: 'zxing_reader.wasm',
    label: '条码引擎',
    group: 'barcode',
    approxBytes: 946_307,
    minBytes: 500_000,
    contentType: 'application/wasm',
  },
  {
    relPath: 'wasm/ort-wasm-simd-threaded.wasm',
    fileName: 'ort-wasm-simd-threaded.wasm',
    label: 'AI 运行核心 (WASM)',
    group: 'runtime',
    approxBytes: 14_848_852,
    minBytes: 5_000_000,
    contentType: 'application/wasm',
  },
  {
    relPath: 'wasm/ort-wasm-simd-threaded.mjs',
    fileName: 'ort-wasm-simd-threaded.mjs',
    label: 'AI 引导脚本',
    group: 'runtime',
    approxBytes: 24_738,
    minBytes: 5_000,
    contentType: 'text/javascript',
  },
  {
    relPath: 'models/det.onnx',
    fileName: 'det.onnx',
    label: '文字定位模型',
    group: 'waybill',
    approxBytes: 4_745_517,
    minBytes: 4_000_000,
    contentType: 'application/octet-stream',
  },
  {
    relPath: 'models/rec.onnx',
    fileName: 'rec.onnx',
    label: '快递单号英数模型',
    group: 'waybill',
    approxBytes: 7_830_888,
    minBytes: 7_000_000,
    contentType: 'application/octet-stream',
  },
  {
    relPath: 'models/en_dict.txt',
    fileName: 'en_dict.txt',
    label: '英数字典',
    group: 'waybill',
    approxBytes: 1_416,
    minBytes: 500,
    contentType: 'text/plain; charset=utf-8',
  },
  {
    relPath: 'models/ch_rec.onnx',
    fileName: 'ch_rec.onnx',
    label: '中文可搜索 PDF 模型',
    group: 'chinese_pdf',
    approxBytes: 10_857_958,
    minBytes: 9_500_000,
    contentType: 'application/octet-stream',
  },
  {
    relPath: 'models/ch_dict.txt',
    fileName: 'ch_dict.txt',
    label: '中文字典',
    group: 'chinese_pdf',
    approxBytes: 26_000,
    minBytes: 20_000,
    contentType: 'text/plain; charset=utf-8',
  },
];

export interface CachedAssetStatus {
  asset: OcrAssetDescriptor;
  cached: boolean;
  bytes: number;
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

export function resolveAssetCacheUrl(relPath: string, baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}${relPath.replace(/^\/+/, '')}`;
}

export function findAssetDescriptor(relPathOrName: string): OcrAssetDescriptor | undefined {
  const clean = relPathOrName.replace(/\\/g, '/').replace(/^\/+/, '');
  const baseName = clean.split('/').pop()?.toLowerCase() ?? '';
  return OCR_ASSET_CATALOG.find(
    (a) => a.relPath.toLowerCase() === clean.toLowerCase() || a.fileName.toLowerCase() === baseName,
  );
}

/**
 * Fetch an ONNX model or WASM runtime with persistent browser Cache Storage (`ops-toolbox-ocr-models-v1`).
 * Survives tab close, browser restart, and GitHub Pages' 10-minute default HTTP max-age.
 */
export async function fetchAssetWithCache(
  relPath: string,
  baseUrl: string,
  options: {
    onProgress?: (loadedBytes: number, totalBytes: number, fromCache: boolean) => void;
    retries?: number;
  } = {},
): Promise<{ buffer: ArrayBuffer; fromCache: boolean }> {
  const descriptor = findAssetDescriptor(relPath);
  const url = resolveAssetCacheUrl(relPath, baseUrl);
  const minBytes = descriptor?.minBytes ?? 1;
  const approxBytes = descriptor?.approxBytes ?? 0;
  const contentType = descriptor?.contentType ?? 'application/octet-stream';
  const hasCacheApi = typeof caches !== 'undefined';

  if (hasCacheApi) {
    try {
      const cache = await caches.open(OCR_MODEL_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        const buf = await cached.arrayBuffer();
        if (buf.byteLength >= minBytes) {
          options.onProgress?.(buf.byteLength, buf.byteLength, true);
          return { buffer: buf, fromCache: true };
        }
      }
    } catch {
      // Cache Storage may be unavailable in strict private mode
    }
  }

  const maxAttempts = Math.max(1, (options.retries ?? 2) + 1);
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, { cache: 'default' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const headerLen = Number(res.headers.get('content-length') || '0');
      const totalEstimate = headerLen > 0 ? headerLen : approxBytes;
      let buffer: ArrayBuffer;

      if (res.body && options.onProgress) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            options.onProgress(received, Math.max(totalEstimate, received), false);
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
        options.onProgress?.(buffer.byteLength, buffer.byteLength, false);
      }

      if (buffer.byteLength < minBytes) {
        throw new Error(`文件不完整（${buffer.byteLength} 字节）`);
      }

      if (hasCacheApi) {
        try {
          const cache = await caches.open(OCR_MODEL_CACHE_NAME);
          await cache.put(
            url,
            new Response(buffer.slice(0), {
              headers: { 'Content-Type': contentType },
            }),
          );
        } catch {
          // Ignore quota or private-mode errors
        }
      }

      return { buffer, fromCache: false };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }
  }

  throw new Error(
    `下载 ${descriptor?.label ?? relPath} 失败（${lastError?.message ?? '网络异常'}）。大陆未开加速时可重试，或在高级设置中直接导入离线模型包。`,
  );
}

export async function inspectCachedAssets(baseUrl: string): Promise<CachedAssetStatus[]> {
  if (typeof caches === 'undefined') {
    return OCR_ASSET_CATALOG.map((asset) => ({ asset, cached: false, bytes: 0 }));
  }
  try {
    const cache = await caches.open(OCR_MODEL_CACHE_NAME);
    const out: CachedAssetStatus[] = [];
    for (const asset of OCR_ASSET_CATALOG) {
      const url = resolveAssetCacheUrl(asset.relPath, baseUrl);
      const match = await cache.match(url);
      if (match && match.ok) {
        const buf = await match.arrayBuffer();
        const valid = buf.byteLength >= asset.minBytes;
        out.push({ asset, cached: valid, bytes: valid ? buf.byteLength : 0 });
      } else {
        out.push({ asset, cached: false, bytes: 0 });
      }
    }
    return out;
  } catch {
    return OCR_ASSET_CATALOG.map((asset) => ({ asset, cached: false, bytes: 0 }));
  }
}

export async function clearAllCachedOcrAssets(): Promise<void> {
  if (typeof caches !== 'undefined') {
    await caches.delete(OCR_MODEL_CACHE_NAME);
  }
}

/**
 * Package all currently cached OCR models & WASM files into an offline ZIP bundle
 * so colleagues without VPN can import them in 1 second without downloading from GitHub Pages.
 */
export async function exportCachedModelsAsZip(baseUrl: string): Promise<{
  blob: Blob;
  count: number;
  totalBytes: number;
}> {
  if (typeof caches === 'undefined') {
    throw new Error('当前浏览器不支持离线模型缓存打包');
  }
  const cache = await caches.open(OCR_MODEL_CACHE_NAME);
  const zip = new JSZip();
  let count = 0;
  let totalBytes = 0;

  for (const asset of OCR_ASSET_CATALOG) {
    const url = resolveAssetCacheUrl(asset.relPath, baseUrl);
    const match = await cache.match(url);
    if (!match || !match.ok) continue;
    const buf = await match.arrayBuffer();
    if (buf.byteLength < asset.minBytes) continue;
    zip.file(asset.relPath, buf);
    count++;
    totalBytes += buf.byteLength;
  }

  if (count === 0) {
    throw new Error('本机尚未缓存任何模型文件，请先点击「提前下载并缓存」或完成一次识别后再导出');
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'STORE', // .onnx/.wasm already compressed/dense; STORE zips in <200ms
  });
  return { blob, count, totalBytes };
}

/**
 * Import an offline model ZIP or individual .onnx/.wasm/.txt/.mjs files directly into Cache Storage.
 */
export async function importOfflineModelFiles(
  files: File[],
  baseUrl: string,
): Promise<{ imported: string[]; skipped: string[] }> {
  if (typeof caches === 'undefined') {
    throw new Error('当前浏览器不支持本地模型缓存（请退出无痕模式后重试）');
  }
  const cache = await caches.open(OCR_MODEL_CACHE_NAME);
  const imported: string[] = [];
  const skipped: string[] = [];

  const storeBytes = async (name: string, bytes: ArrayBuffer) => {
    const desc = findAssetDescriptor(name);
    if (!desc) {
      skipped.push(name);
      return;
    }
    if (bytes.byteLength < desc.minBytes) {
      skipped.push(`${name}（文件不完整）`);
      return;
    }
    const url = resolveAssetCacheUrl(desc.relPath, baseUrl);
    await cache.put(
      url,
      new Response(bytes, { headers: { 'Content-Type': desc.contentType } }),
    );
    imported.push(desc.label);
  };

  for (const file of files) {
    if (file.name.toLowerCase().endsWith('.zip')) {
      const zip = await JSZip.loadAsync(await file.arrayBuffer());
      const entries = Object.values(zip.files);
      for (const entry of entries) {
        if (entry.dir) continue;
        const buf = await entry.async('arraybuffer');
        await storeBytes(entry.name, buf);
      }
    } else {
      await storeBytes(file.name, await file.arrayBuffer());
    }
  }

  return { imported, skipped };
}
