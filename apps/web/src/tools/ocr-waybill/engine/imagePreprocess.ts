import type { BBox } from '../core/combiner';

export interface RgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Bilinear resize over pure RGBA Uint8ClampedArray (works inside Web Workers on all browsers,
 * even without OffscreenCanvas support).
 */
export function scaleRgbaBilinear(
  src: RgbaImage,
  dstW: number,
  dstH: number,
): RgbaImage {
  const safeW = Math.max(1, Math.round(dstW));
  const safeH = Math.max(1, Math.round(dstH));
  if (safeW === src.width && safeH === src.height) {
    return { data: new Uint8ClampedArray(src.data), width: safeW, height: safeH };
  }

  const out = new Uint8ClampedArray(safeW * safeH * 4);
  const scaleX = src.width / safeW;
  const scaleY = src.height / safeH;
  const srcData = src.data;
  const srcW = src.width;
  const srcH = src.height;

  for (let y = 0; y < safeH; y++) {
    const fy = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = Math.max(0, Math.min(1, fy - y0));
    const iy0 = y0 * srcW;
    const iy1 = y1 * srcW;

    for (let x = 0; x < safeW; x++) {
      const fx = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = Math.max(0, Math.min(1, fx - x0));

      const i00 = (iy0 + x0) * 4;
      const i10 = (iy0 + x1) * 4;
      const i01 = (iy1 + x0) * 4;
      const i11 = (iy1 + x1) * 4;

      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const dstIdx = (y * safeW + x) * 4;
      out[dstIdx] = Math.round(
        srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11,
      );
      out[dstIdx + 1] = Math.round(
        srcData[i00 + 1] * w00 +
          srcData[i10 + 1] * w10 +
          srcData[i01 + 1] * w01 +
          srcData[i11 + 1] * w11,
      );
      out[dstIdx + 2] = Math.round(
        srcData[i00 + 2] * w00 +
          srcData[i10 + 2] * w10 +
          srcData[i01 + 2] * w01 +
          srcData[i11 + 2] * w11,
      );
      out[dstIdx + 3] = 255;
    }
  }
  return { data: out, width: safeW, height: safeH };
}

export function cropRgba(src: RgbaImage, bbox: BBox): RgbaImage | null {
  const x0 = Math.max(0, Math.floor(bbox[0]));
  const y0 = Math.max(0, Math.floor(bbox[1]));
  const x1 = Math.min(src.width, Math.ceil(bbox[2]));
  const y1 = Math.min(src.height, Math.ceil(bbox[3]));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 2 || h < 2) return null;

  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcStart = ((y0 + y) * src.width + x0) * 4;
    const dstStart = y * w * 4;
    out.set(src.data.subarray(srcStart, srcStart + w * 4), dstStart);
  }
  return { data: out, width: w, height: h };
}

export function rotateRgba90CCW(src: RgbaImage): RgbaImage {
  const dstW = src.height;
  const dstH = src.width;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const srcIdx = (y * src.width + x) * 4;
      const dx = y;
      const dy = src.width - 1 - x;
      const dstIdx = (dy * dstW + dx) * 4;
      out[dstIdx] = src.data[srcIdx];
      out[dstIdx + 1] = src.data[srcIdx + 1];
      out[dstIdx + 2] = src.data[srcIdx + 2];
      out[dstIdx + 3] = 255;
    }
  }
  return { data: out, width: dstW, height: dstH };
}

/**
 * Percentile luminance stretch (similar to PIL.ImageOps.autocontrast) to rescue faint thermal labels.
 */
export function autoContrastGrayRgba(src: RgbaImage): RgbaImage {
  const pixelCount = src.width * src.height;
  const gray = new Uint8Array(pixelCount);
  const hist = new Uint32Array(256);

  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const lum = Math.round(
      0.299 * src.data[o] + 0.587 * src.data[o + 1] + 0.114 * src.data[o + 2],
    );
    gray[i] = lum;
    hist[lum]++;
  }

  const clipCount = Math.floor(pixelCount * 0.02);
  let lo = 0;
  let acc = 0;
  while (lo < 255 && acc + hist[lo] <= clipCount) {
    acc += hist[lo];
    lo++;
  }
  let hi = 255;
  acc = 0;
  while (hi > lo && acc + hist[hi] <= clipCount) {
    acc += hist[hi];
    hi--;
  }

  const span = Math.max(1, hi - lo);
  const out = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const stretched = Math.max(0, Math.min(255, Math.round(((gray[i] - lo) * 255) / span)));
    const o = i * 4;
    out[o] = stretched;
    out[o + 1] = stretched;
    out[o + 2] = stretched;
    out[o + 3] = 255;
  }
  return { data: out, width: src.width, height: src.height };
}

/**
 * Crop strip directly above a detected OCR tracking-number row for localized barcode re-scan.
 */
export function cropAboveNumberStrip(
  src: RgbaImage,
  bbox: BBox,
): { crop: RgbaImage; offsetX: number; offsetY: number } | null {
  const [x0, y0, x1, y1] = bbox;
  const textW = Math.max(1, x1 - x0);
  const textH = Math.max(1, y1 - y0);
  const left = Math.max(0, Math.floor(x0 - textW * 0.35));
  const right = Math.min(src.width, Math.ceil(x1 + textW * 0.35));
  const top = Math.max(0, Math.floor(y0 - Math.max(textH * 6.5, 90)));
  const bottom = Math.min(src.height, Math.ceil(y0 - Math.max(textH * 0.1, 4)));
  if (right - left < 80 || bottom - top < 32) return null;

  const cropped = cropRgba(src, [left, top, right, bottom]);
  if (!cropped) return null;
  return {
    crop: autoContrastGrayRgba(cropped),
    offsetX: left,
    offsetY: top,
  };
}

/**
 * Build PaddleOCR DBNet input tensor [1, 3, H, W] (H & W multiples of 32).
 * Uses PaddleOCR BGR channel order with ImageNet normalization.
 */
export function buildDetTensorData(
  src: RgbaImage,
  maxSide = 960,
): { data: Float32Array; width: number; height: number } {
  let ratio = 1;
  const longSide = Math.max(src.width, src.height);
  if (longSide > maxSide) {
    ratio = maxSide / longSide;
  }
  const targetW = Math.max(32, Math.round((src.width * ratio) / 32) * 32);
  const targetH = Math.max(32, Math.round((src.height * ratio) / 32) * 32);
  const resized = scaleRgbaBilinear(src, targetW, targetH);

  const area = targetW * targetH;
  const tensor = new Float32Array(3 * area);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];

  for (let i = 0; i < area; i++) {
    const o = i * 4;
    // BGR order as trained in PaddleOCR (cv2.imread)
    const b = resized.data[o + 2] / 255;
    const g = resized.data[o + 1] / 255;
    const r = resized.data[o] / 255;
    tensor[i] = (b - mean[0]) / std[0];
    tensor[area + i] = (g - mean[1]) / std[1];
    tensor[2 * area + i] = (r - mean[2]) / std[2];
  }

  return { data: tensor, width: targetW, height: targetH };
}

/**
 * Build PaddleOCR recognition input tensor [1, 3, targetHeight, targetWidth].
 * Keeps aspect ratio and pads right side if narrower than minWidth.
 */
export function buildRecTensorData(
  crop: RgbaImage,
  targetHeight = 48,
  maxWidth = 640,
): { data: Float32Array; width: number; height: number } {
  const work = crop.height > crop.width * 1.5 ? rotateRgba90CCW(crop) : crop;
  const ratio = work.width / Math.max(1, work.height);
  const scaledW = Math.max(16, Math.min(maxWidth, Math.ceil(targetHeight * ratio)));
  const resized = scaleRgbaBilinear(work, scaledW, targetHeight);

  const area = scaledW * targetHeight;
  const tensor = new Float32Array(3 * area);

  for (let i = 0; i < area; i++) {
    const o = i * 4;
    // PaddleOCR rec normalization: (pixel / 255 - 0.5) / 0.5 in BGR order
    tensor[i] = (resized.data[o + 2] / 255 - 0.5) / 0.5;
    tensor[area + i] = (resized.data[o + 1] / 255 - 0.5) / 0.5;
    tensor[2 * area + i] = (resized.data[o] / 255 - 0.5) / 0.5;
  }

  return { data: tensor, width: scaledW, height: targetHeight };
}
