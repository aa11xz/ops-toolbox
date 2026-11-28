import { describe, expect, it } from 'vitest';
import {
  findAssetDescriptor,
  OCR_ASSET_CATALOG,
  resolveAssetCacheUrl,
} from '../modelCacheStore';

describe('OCR persistent asset cache catalog', () => {
  it('registers both WASM runtimes and ONNX models for permanent Cache Storage persistence', () => {
    const paths = OCR_ASSET_CATALOG.map((a) => a.relPath);
    expect(paths).toContain('wasm/zxing_reader.wasm');
    expect(paths).toContain('wasm/ort-wasm-simd-threaded.wasm');
    expect(paths).toContain('wasm/ort-wasm-simd-threaded.mjs');
    expect(paths).toContain('models/det.onnx');
    expect(paths).toContain('models/rec.onnx');
    expect(paths).toContain('models/ch_rec.onnx');
  });

  it('matches nested ZIP paths and bare filenames cleanly for offline model import', () => {
    expect(findAssetDescriptor('models/det.onnx')?.fileName).toBe('det.onnx');
    expect(findAssetDescriptor('nested/folder/ch_rec.onnx')?.relPath).toBe('models/ch_rec.onnx');
    expect(findAssetDescriptor('ZXING_READER.WASM')?.relPath).toBe('wasm/zxing_reader.wasm');
    expect(findAssetDescriptor('random.png')).toBeUndefined();
  });

  it('normalizes canonical Cache Storage URLs consistently across base URLs', () => {
    expect(resolveAssetCacheUrl('models/det.onnx', 'https://aa11xz.github.io/ops-toolbox')).toBe(
      'https://aa11xz.github.io/ops-toolbox/models/det.onnx',
    );
    expect(resolveAssetCacheUrl('/wasm/zxing_reader.wasm', 'http://127.0.0.1:4173/ops-toolbox/')).toBe(
      'http://127.0.0.1:4173/ops-toolbox/wasm/zxing_reader.wasm',
    );
  });
});
