export interface VersionedConfig<TData> {
  schemaVersion: number;
  updatedAt: string;
  data: TData;
}

export function loadVersionedConfig<TData>(
  storageKey: string,
  migrator: (raw: unknown) => TData,
  fallback: () => TData,
): TData {
  try {
    if (typeof localStorage === 'undefined') return fallback();
    const raw = localStorage.getItem(storageKey);
    if (!raw) return fallback();
    const parsed = JSON.parse(raw) as unknown;
    return migrator(parsed);
  } catch {
    return fallback();
  }
}

export function saveVersionedConfig<TData>(
  storageKey: string,
  schemaVersion: number,
  data: TData,
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const envelope: VersionedConfig<TData> = {
      schemaVersion,
      updatedAt: new Date().toISOString(),
      data,
    };
    localStorage.setItem(storageKey, JSON.stringify(envelope));
  } catch {
    // Ignore quota/private-mode storage failures gracefully
  }
}
