import type { ToolManifest } from '../../platform/registry/types';

export const imageToPdfManifest: ToolManifest = {
  id: 'image-to-pdf',
  name: '批量图片转 PDF',
  mobileName: '图转PDF',
  shortDesc: '排序合并或独立打包ZIP',
  badge: '轻量版',
  category: 'document',
  status: 'active',
  executionMode: 'browser-worker',
  order: 3,
  privacyBadge: '100% 浏览器本地计算',
};
