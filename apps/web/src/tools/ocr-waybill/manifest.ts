import type { ToolManifest } from '../../platform/registry/types';

export const ocrWaybillManifest: ToolManifest = {
  id: 'ocr-waybill',
  name: '快递单号识别',
  mobileName: '识单号',
  shortDesc: '条码+本地AI识别 · 左图右改复核',
  badge: '新',
  category: 'ai-ocr',
  status: 'active',
  executionMode: 'browser-worker',
  order: 4,
  privacyBadge: '100% 浏览器本地识别',
};
