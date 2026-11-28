import {
  prepareZXingModule,
  readBarcodes,
  type ReadInputBarcodeFormat,
  type ReaderOptions,
} from 'zxing-wasm/reader';
import {
  fetchAssetWithCache,
  normalizeBaseUrl,
} from '../../../platform/ocr/modelCacheStore';
import type { RulePreset } from '../schema';
import {
  bboxArea,
  quadToBBox,
  type BarcodeCandidate,
  type BarcodeQuad,
} from '../core/combiner';
import { extractTrackingMatches } from '../core/numberRules';
import { autoContrastGrayRgba, type RgbaImage } from './imagePreprocess';

/**
 * Strictly limit barcode decoding to 1D linear formats used by Chinese couriers.
 * Explicitly EXCLUDES QRCode, DataMatrix, Aztec, PDF417, and retail EAN-13/UPC codes.
 */
export const COURIER_1D_FORMATS: ReadInputBarcodeFormat[] = [
  'Code128',
  'Code39',
  'Code93',
  'ITF',
];

let zxingPreparedPromise: Promise<void> | null = null;

export async function ensureZxingReady(baseUrl: string): Promise<void> {
  if (zxingPreparedPromise) return zxingPreparedPromise;
  const normalizedBase = normalizeBaseUrl(baseUrl);

  zxingPreparedPromise = (async () => {
    try {
      // Load zxing_reader.wasm through persistent Cache Storage (0 re-fetch after 10-min HTTP expiry)
      const { buffer } = await fetchAssetWithCache('wasm/zxing_reader.wasm', normalizedBase, {
        retries: 2,
      });
      prepareZXingModule({
        overrides: {
          wasmBinary: buffer,
        },
      });
    } catch {
      // Fallback to locateFile URL if Cache Storage / direct fetch fails
      prepareZXingModule({
        overrides: {
          locateFile: (path: string) => {
            if (path.endsWith('.wasm')) {
              return `${normalizedBase}wasm/zxing_reader.wasm`;
            }
            return `${normalizedBase}wasm/${path}`;
          },
        },
      });
    }
  })().catch((err) => {
    zxingPreparedPromise = null;
    throw err;
  });

  return zxingPreparedPromise;
}

function toImageDataLike(img: RgbaImage): ImageData {
  if (typeof ImageData !== 'undefined') {
    const copy = new Uint8ClampedArray(img.data.length);
    copy.set(img.data);
    return new ImageData(copy, img.width, img.height);
  }
  return {
    data: img.data,
    width: img.width,
    height: img.height,
    colorSpace: 'srgb',
  } as ImageData;
}

async function runSingleBarcodePass(
  img: RgbaImage,
  preset: RulePreset,
  offsetX = 0,
  offsetY = 0,
): Promise<BarcodeCandidate[]> {
  const options: ReaderOptions = {
    formats: COURIER_1D_FORMATS,
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
    maxNumberOfSymbols: 8,
  };

  const results = await readBarcodes(toImageDataLike(img), options);
  const candidates: BarcodeCandidate[] = [];

  for (const r of results) {
    if (!r.isValid) continue;
    const raw = (r.text || '').trim();
    if (!raw) continue;

    let quad: BarcodeQuad | null = null;
    if (r.position) {
      const p = r.position;
      quad = [
        [p.topLeft.x + offsetX, p.topLeft.y + offsetY],
        [p.topRight.x + offsetX, p.topRight.y + offsetY],
        [p.bottomLeft.x + offsetX, p.bottomLeft.y + offsetY],
        [p.bottomRight.x + offsetX, p.bottomRight.y + offsetY],
      ];
    }
    const bbox = quadToBBox(quad);
    const area = bboxArea(bbox);

    for (const value of extractTrackingMatches(raw, preset, { isBarcodePayload: true })) {
      candidates.push({
        value,
        format: r.format || 'Code128',
        position: quad,
        bbox,
        area,
      });
    }
  }
  return candidates;
}

/**
 * Decode 1D courier barcodes from a working RGBA image.
 * Automatically retries with auto-contrast grayscale enhancement if the first pass finds none.
 */
export async function decodeCourierBarcodes(
  img: RgbaImage,
  preset: RulePreset,
  baseUrl: string,
  options: { offsetX?: number; offsetY?: number; skipContrastRetry?: boolean } = {},
): Promise<BarcodeCandidate[]> {
  await ensureZxingReady(baseUrl);
  const offsetX = options.offsetX ?? 0;
  const offsetY = options.offsetY ?? 0;

  const firstPass = await runSingleBarcodePass(img, preset, offsetX, offsetY);
  if (firstPass.length > 0 || options.skipContrastRetry) {
    return firstPass;
  }

  const enhanced = autoContrastGrayRgba(img);
  return runSingleBarcodePass(enhanced, preset, offsetX, offsetY);
}
