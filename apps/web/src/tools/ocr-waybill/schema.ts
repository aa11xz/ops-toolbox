export type RulePreset = 'mainstream_cn' | 'strict_digits_12_14';
export type RecognitionMode = 'smart_cascade' | 'strict_dual';

export interface WaybillToolConfig {
  schemaVersion: 2;
  mode: RecognitionMode;
  rulePreset: RulePreset;
  /** Automatically start recognizing as soon as images are pasted, dropped, or picked. */
  autoStart: boolean;
  /** Reserved for future optional remote OCR endpoint (Phase 3 / cloud / local GPU). */
  remoteEndpoint: string;
}

export const WAYBILL_CONFIG_STORAGE_KEY = 'ops_toolbox_waybill_config_v2';

export function createDefaultWaybillConfig(): WaybillToolConfig {
  return {
    schemaVersion: 2,
    mode: 'smart_cascade',
    rulePreset: 'mainstream_cn',
    autoStart: true,
    remoteEndpoint: '',
  };
}

export function migrateWaybillConfig(raw: unknown): WaybillToolConfig {
  const defaults = createDefaultWaybillConfig();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as { data?: Record<string, unknown>; url?: string };
  const data = (obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<
    string,
    unknown
  >;

  const mode: RecognitionMode =
    data.mode === 'strict_dual' ? 'strict_dual' : 'smart_cascade';
  const rulePreset: RulePreset =
    data.rulePreset === 'strict_digits_12_14' ? 'strict_digits_12_14' : 'mainstream_cn';
  const autoStart = data.autoStart === false ? false : true;
  const remoteEndpoint =
    typeof data.remoteEndpoint === 'string'
      ? data.remoteEndpoint
      : typeof data.url === 'string'
        ? data.url
        : '';

  return {
    schemaVersion: 2,
    mode,
    rulePreset,
    autoStart,
    remoteEndpoint,
  };
}
