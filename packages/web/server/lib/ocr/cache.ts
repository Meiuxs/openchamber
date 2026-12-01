import { createHash } from 'node:crypto';

export type OcrCacheEntry = { text: string; engine: string; truncated: boolean };

export type OcrCache = {
  get(key: string): OcrCacheEntry | undefined;
  set(key: string, value: OcrCacheEntry): void;
};

export const ocrCacheKey = (bytes: Uint8Array, mimeType: string, languages: string[]): string => (
  `${createHash('sha256').update(bytes).digest('hex')}:${mimeType}:${languages.join(',')}`
);

export const createOcrCache = (options: { maxEntries?: number; ttlMs?: number; now?: () => number } = {}): OcrCache => {
  const maxEntries = options.maxEntries ?? 100;
  const ttlMs = options.ttlMs ?? 60 * 60 * 1000;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { value: OcrCacheEntry; expiresAt: number }>();
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= now()) {
        entries.delete(key);
        return undefined;
      }
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, expiresAt: now() + ttlMs });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
  };
};
