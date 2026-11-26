import type { ToolManifest } from '../../platform/registry/types';

export const ocrWaybillManifest: ToolManifest = {
  id: 'ocr-waybill',
  name: 'AI 快递单号与 OCR',
  mobileName: '单号OCR',
  shortDesc: '双链路识别 + 左图右改复核',
  badge: '二期',
  category: 'ai-ocr',
  status: 'planned',
  executionMode: 'remote-http',
  order: 4,
  privacyBadge: '需连接二期 OCR 服务',
};
