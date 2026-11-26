import React, { Suspense, useMemo, useState } from 'react';
import { TOOL_PLUGINS } from '../platform/registry';
import { AppShell } from '../platform/layout/AppShell';
import { ErrorBoundary } from '../platform/ui/ErrorBoundary';
import { ToastProvider } from '../platform/ui/ToastContext';

export function App() {
  const [activeId, setActiveId] = useState<string>(TOOL_PLUGINS[0]?.manifest.id ?? '');

  const LazyToolComponent = useMemo(() => {
    const plugin = TOOL_PLUGINS.find((p) => p.manifest.id === activeId) ?? TOOL_PLUGINS[0];
    return React.lazy(plugin.loadComponent);
  }, [activeId]);

  return (
    <ToastProvider>
      <AppShell plugins={TOOL_PLUGINS} activeId={activeId} onSelect={setActiveId}>
        <ErrorBoundary key={activeId}>
          <Suspense
            fallback={
              <div className="card">
                <div className="card-sub">正在加载工具模块...</div>
              </div>
            }
          >
            <LazyToolComponent />
          </Suspense>
        </ErrorBoundary>
      </AppShell>
    </ToastProvider>
  );
}

export default App;
