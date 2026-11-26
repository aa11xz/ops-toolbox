export type TaskPhase =
  | 'queued'
  | 'reading'
  | 'processing'
  | 'exporting'
  | 'completed'
  | 'failed';

export interface TaskProgressEvent {
  phase: TaskPhase;
  percent: number;
  message: string;
  detail?: string;
}

export interface ExecutionProvider<TInput, TOutput> {
  readonly mode: 'browser-worker' | 'remote-http';
  run(
    input: TInput,
    onProgress: (event: TaskProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<TOutput>;
}

export interface WorkerProgressMessage {
  type: 'progress';
  requestId: string;
  event: TaskProgressEvent;
}

export interface WorkerResultMessage<TOutput> {
  type: 'result';
  requestId: string;
  data: TOutput;
}

export interface WorkerErrorMessage {
  type: 'error';
  requestId: string;
  error: string;
}

export type WorkerResponseMessage<TOutput> =
  | WorkerProgressMessage
  | WorkerResultMessage<TOutput>
  | WorkerErrorMessage;
