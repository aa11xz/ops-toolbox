import type { ToolManifest } from '../../platform/registry/types';

export const imageToPdfManifest: ToolManifest = {
  id: 'image-to-pdf',
  name: '批量图片转 PDF',
  mobileName: '图转PDF',
  shortDesc: '纯图合成 · 可选中文可搜索文字层',
  badge: '含OCR',
  category: 'document',
  status: 'active',
  executionMode: 'browser-worker',
  order: 3,
  privacyBadge: '100% 浏览器本地计算',
};
