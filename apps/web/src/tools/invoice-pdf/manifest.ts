import type { ToolManifest } from '../../platform/registry/types';

export const invoicePdfManifest: ToolManifest = {
  id: 'invoice-pdf',
  name: 'PDF 发票解析',
  mobileName: '发票解析',
  shortDesc: '28字段提取与汇总导出',
  badge: '一期',
  category: 'document',
  status: 'active',
  executionMode: 'browser-worker',
  order: 2,
  privacyBadge: '100% 浏览器本地计算',
};
