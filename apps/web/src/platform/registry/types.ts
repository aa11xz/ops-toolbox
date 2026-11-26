import type { ComponentType } from 'react';

export type ToolCategory = 'data' | 'document' | 'ai-ocr';
export type ToolStatus = 'active' | 'beta' | 'planned';
export type ExecutionMode = 'browser-worker' | 'remote-http' | 'hybrid';

export interface ToolManifest {
  id: string;
  name: string;
  mobileName: string;
  shortDesc: string;
  badge: string;
  category: ToolCategory;
  status: ToolStatus;
  executionMode: ExecutionMode;
  order: number;
  privacyBadge: string;
}

export interface ToolPlugin {
  manifest: ToolManifest;
  loadComponent: () => Promise<{ default: ComponentType }>;
}
