import type {
  ExecutionProvider,
  TaskProgressEvent,
  WorkerResponseMessage,
} from './types';

let seq = 0;

export function runInWorker<TInput, TOutput>(
  createWorker: () => Worker,
  payload: TInput,
  onProgress?: (event: TaskProgressEvent) => void,
  transferables: Transferable[] = [],
  signal?: AbortSignal,
): Promise<TOutput> {
  return new Promise<TOutput>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('任务已取消'));
      return;
    }

    const requestId = `req_${++seq}_${Date.now()}`;
    const worker = createWorker();

    const cleanup = () => {
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      cleanup();
      reject(new Error('任务已被用户取消'));
    };

    signal?.addEventListener('abort', onAbort);

    worker.onmessage = (e: MessageEvent<WorkerResponseMessage<TOutput>>) => {
      const msg = e.data;
      if (!msg || msg.requestId !== requestId) return;
      if (msg.type === 'progress') {
        onProgress?.(msg.event);
      } else if (msg.type === 'result') {
        cleanup();
        resolve(msg.data);
      } else if (msg.type === 'error') {
        cleanup();
        reject(new Error(msg.error));
      }
    };

    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || '后台计算线程发生未知错误'));
    };

    worker.postMessage({ requestId, payload }, transferables);
  });
}

export class RemoteHttpProvider<TInput extends FormData | Record<string, unknown>, TOutput>
  implements ExecutionProvider<TInput, TOutput>
{
  readonly mode = 'remote-http';
  private readonly baseUrl: string;
  private readonly endpoint: string;

  constructor(baseUrl: string, endpoint: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.endpoint = endpoint;
  }

  async run(
    input: TInput,
    onProgress: (event: TaskProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<TOutput> {
    onProgress({ phase: 'processing', percent: 25, message: '正在连接 OCR 服务...' });
    const isForm = typeof FormData !== 'undefined' && input instanceof FormData;
    const res = await fetch(`${this.baseUrl}${this.endpoint}`, {
      method: 'POST',
      body: isForm ? input : JSON.stringify(input),
      headers: isForm ? undefined : { 'Content-Type': 'application/json' },
      signal,
    });
    if (!res.ok) {
      throw new Error(`OCR 服务返回错误状态 ${res.status}`);
    }
    const data = (await res.json()) as TOutput;
    onProgress({ phase: 'completed', percent: 100, message: 'OCR 服务响应完成' });
    return data;
  }
}
