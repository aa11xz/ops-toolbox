export interface TemplateConfig {
  schemaVersion: 1;
  enabled: boolean;
}

export function defaultTemplateConfig(): TemplateConfig {
  return { schemaVersion: 1, enabled: true };
}
