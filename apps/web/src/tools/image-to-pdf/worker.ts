import type { TaskProgressEvent } from '../../platform/execution/types';
import {
  convertImagesToPdfOutput,
  type ImageItemInput,
  type ImageOutputMode,
  type ImagePageSizeMode,
} from './core/converter';

export interface ImageToPdfWorkerRequest {
  items: ImageItemInput[];
  mode: ImageOutputMode;
  sizeMode: ImagePageSizeMode;
  mergedFilename: string;
}

const workerScope = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((e: MessageEvent<{ requestId: string; payload: ImageToPdfWorkerRequest }>) => void) | null;
};

function postProgress(requestId: string, event: TaskProgressEvent) {
  workerScope.postMessage({ type: 'progress', requestId, event });
}

workerScope.onmessage = async (
  e: MessageEvent<{ requestId: string; payload: ImageToPdfWorkerRequest }>,
) => {
  const { requestId, payload } = e.data;
  try {
    postProgress(requestId, {
      phase: 'processing',
      percent: 45,
      message: `正在合成 ${payload.items.length} 张图片为 PDF...`,
    });
    const out = await convertImagesToPdfOutput(payload.items, {
      mode: payload.mode,
      sizeMode: payload.sizeMode,
      mergedFilename: payload.mergedFilename,
    });
    workerScope.postMessage({ type: 'result', requestId, data: out }, [out.buffer]);
  } catch (err) {
    workerScope.postMessage({
      type: 'error',
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
