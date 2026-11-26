import type { TaskProgressEvent } from '../../platform/execution/types';
import {
  exportInvoiceZipPackage,
  exportMergedInvoiceExcel,
  type ParsedInvoiceRecord,
} from './core/invoiceExporter';

export type InvoiceWorkerRequest =
  | { kind: 'exportMerged'; records: ParsedInvoiceRecord[] }
  | { kind: 'exportZip'; records: ParsedInvoiceRecord[] };

export interface InvoiceWorkerResponse {
  buffer: ArrayBuffer;
  filename: string;
  mime: string;
}

const workerScope = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((e: MessageEvent<{ requestId: string; payload: InvoiceWorkerRequest }>) => void) | null;
};

function postProgress(requestId: string, event: TaskProgressEvent) {
  workerScope.postMessage({ type: 'progress', requestId, event });
}

workerScope.onmessage = async (
  e: MessageEvent<{ requestId: string; payload: InvoiceWorkerRequest }>,
) => {
  const { requestId, payload } = e.data;
  try {
    postProgress(requestId, {
      phase: 'exporting',
      percent: 50,
      message:
        payload.kind === 'exportZip'
          ? '正在生成按销售方命名的明细 Excel 并打包 ZIP...'
          : '正在生成汇总及明细 Excel...',
    });

    if (payload.kind === 'exportZip') {
      const buffer = await exportInvoiceZipPackage(payload.records);
      workerScope.postMessage(
        {
          type: 'result',
          requestId,
          data: {
            buffer,
            filename: `发票解析结果包_${Date.now()}.zip`,
            mime: 'application/zip',
          } satisfies InvoiceWorkerResponse,
        },
        [buffer],
      );
      return;
    }

    const buffer = await exportMergedInvoiceExcel(payload.records);
    workerScope.postMessage(
      {
        type: 'result',
        requestId,
        data: {
          buffer,
          filename: `发票汇总及明细_${Date.now()}.xlsx`,
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        } satisfies InvoiceWorkerResponse,
      },
      [buffer],
    );
  } catch (err) {
    workerScope.postMessage({
      type: 'error',
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
