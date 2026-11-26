import type { ToolPlugin } from './types';
import { logisticsManifest } from '../../tools/logistics-reconcile/manifest';
import { invoicePdfManifest } from '../../tools/invoice-pdf/manifest';
import { imageToPdfManifest } from '../../tools/image-to-pdf/manifest';
import { ocrWaybillManifest } from '../../tools/ocr-waybill/manifest';

export const TOOL_PLUGINS: ToolPlugin[] = [
  {
    manifest: logisticsManifest,
    loadComponent: () => import('../../tools/logistics-reconcile/ui/LogisticsPage'),
  },
  {
    manifest: invoicePdfManifest,
    loadComponent: () => import('../../tools/invoice-pdf/ui/InvoicePdfPage'),
  },
  {
    manifest: imageToPdfManifest,
    loadComponent: () => import('../../tools/image-to-pdf/ui/ImageToPdfPage'),
  },
  {
    manifest: ocrWaybillManifest,
    loadComponent: () => import('../../tools/ocr-waybill/ui/OcrWaybillPage'),
  },
].sort((a, b) => a.manifest.order - b.manifest.order);

export function getToolPlugin(id: string): ToolPlugin | undefined {
  return TOOL_PLUGINS.find((p) => p.manifest.id === id);
}
