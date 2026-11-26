import type { ToolManifest } from '../../platform/registry/types';

export const logisticsManifest: ToolManifest = {
  id: 'logistics-reconcile',
  name: '物流表格对账中心',
  mobileName: '物流对账',
  shortDesc: 'A1三表核对 + B4逐日续填',
  badge: '融合版',
  category: 'data',
  status: 'active',
  executionMode: 'browser-worker',
  order: 1,
  privacyBadge: '100% 浏览器本地计算',
};
