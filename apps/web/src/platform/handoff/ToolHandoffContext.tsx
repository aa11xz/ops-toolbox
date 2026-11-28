import React, { createContext, useCallback, useContext, useState } from 'react';

export interface TrackingNumberHandoffItem {
  trackingNumber: string;
  fileName: string;
  statusLabel: string;
  source: string;
}

export interface TrackingNumberHandoffPayload {
  kind: 'tracking-number-list';
  createdAt: number;
  batchName: string;
  items: TrackingNumberHandoffItem[];
}

export type ToolHandoffPayload = TrackingNumberHandoffPayload;

interface ToolHandoffContextValue {
  pendingHandoff: ToolHandoffPayload | null;
  handoffToTool: (targetToolId: string, payload: ToolHandoffPayload) => void;
  clearHandoff: (createdAt?: number) => void;
}

const ToolHandoffContext = createContext<ToolHandoffContextValue>({
  pendingHandoff: null,
  handoffToTool: () => {},
  clearHandoff: () => {},
});

interface ToolHandoffProviderProps {
  onNavigate: (toolId: string) => void;
  children: React.ReactNode;
}

/**
 * Pure in-memory cross-tool handoff bridge.
 * Never persists payloads to localStorage/sessionStorage so business numbers never touch disk.
 */
export function ToolHandoffProvider({ onNavigate, children }: ToolHandoffProviderProps) {
  const [pendingHandoff, setPendingHandoff] = useState<ToolHandoffPayload | null>(null);

  const handoffToTool = useCallback(
    (targetToolId: string, payload: ToolHandoffPayload) => {
      setPendingHandoff(payload);
      onNavigate(targetToolId);
    },
    [onNavigate],
  );

  const clearHandoff = useCallback((createdAt?: number) => {
    setPendingHandoff((prev) => {
      if (!prev) return null;
      if (createdAt !== undefined && prev.createdAt !== createdAt) return prev;
      return null;
    });
  }, []);

  return (
    <ToolHandoffContext.Provider value={{ pendingHandoff, handoffToTool, clearHandoff }}>
      {children}
    </ToolHandoffContext.Provider>
  );
}

export function useToolHandoff(): ToolHandoffContextValue {
  return useContext(ToolHandoffContext);
}
