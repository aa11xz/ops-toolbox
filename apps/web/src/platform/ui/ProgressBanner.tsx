import type { TaskProgressEvent } from '../execution/types';

export function ProgressBanner({ progress }: { progress: TaskProgressEvent | null }) {
  if (!progress || progress.phase === 'completed') return null;

  return (
    <div className="progress-box" role="status" aria-live="polite">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <strong style={{ fontSize: 13.5 }}>{progress.message}</strong>
        <span className="mono badge badge-info">{Math.round(progress.percent)}%</span>
      </div>
      {progress.detail && <div className="card-sub">{progress.detail}</div>}
      <div className="progress-track">
        <div className="progress-fill" style={{ width: `${Math.min(100, Math.max(4, progress.percent))}%` }} />
      </div>
    </div>
  );
}
