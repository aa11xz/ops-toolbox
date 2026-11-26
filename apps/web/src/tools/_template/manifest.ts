import type { ToolManifest } from '../../platform/registry/types';

export const templateManifest: ToolManifest = {
  id: 'template-tool',
  name: '示例新工具',
  mobileName: '示例',
  shortDesc: '新工具开发模板',
  badge: '模板',
  category: 'data',
  status: 'planned',
  executionMode: 'browser-worker',
  order: 99,
  privacyBadge: '100% 本地计算',
};
