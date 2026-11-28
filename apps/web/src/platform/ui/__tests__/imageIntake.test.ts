import { describe, expect, it } from 'vitest';
import {
  extractDataUrlImagesFromHtml,
  filterDuplicateExactFiles,
  isImageFile,
  normalizePastedImageFile,
} from '../imageIntake';

describe('platform image intake (WeChat/QQ paste & drop)', () => {
  it('auto-renames generic clipboard image.png files with timestamp and sequence', () => {
    const generic = new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' });
    const named = new File([new Uint8Array([1, 2, 3])], 'waybill_001.jpg', { type: 'image/jpeg' });

    const r1 = normalizePastedImageFile(generic, 0, '215030');
    const r2 = normalizePastedImageFile(named, 1, '215030');

    expect(r1.name).toBe('剪贴板图片_215030_01.png');
    expect(r2.name).toBe('waybill_001.jpg');
  });

  it('extracts embedded base64 data:image tags from rich HTML clipboard content', () => {
    const html = `<p>wx</p><img src="data:image/png;base64,iVBORw0KGgo=" /><img src="data:image/jpeg;base64,/9j/4AAQ" />`;
    const files = extractDataUrlImagesFromHtml(html, '215031');
    expect(files.length).toBe(2);
    expect(files[0].name).toBe('剪贴板图片_215031_01.png');
    expect(files[1].name).toBe('剪贴板图片_215031_02.jpg');
    expect(isImageFile(files[0])).toBe(true);
  });

  it('skips accidental exact-same file drops while keeping distinct files', () => {
    const f1 = new File([new Uint8Array([1, 2, 3])], 'a.jpg', {
      type: 'image/jpeg',
      lastModified: 1000,
    });
    const f1Dup = new File([new Uint8Array([1, 2, 3])], 'a.jpg', {
      type: 'image/jpeg',
      lastModified: 1000,
    });
    const f2 = new File([new Uint8Array([4, 5, 6, 7])], 'b.jpg', {
      type: 'image/jpeg',
      lastModified: 2000,
    });

    const { fresh, skippedCount } = filterDuplicateExactFiles([f1Dup, f2], [f1]);
    expect(skippedCount).toBe(1);
    expect(fresh.map((f) => f.name)).toEqual(['b.jpg']);
  });
});
