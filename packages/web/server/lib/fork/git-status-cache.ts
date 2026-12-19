import fs from 'node:fs';
import path from 'node:path';

import { createKeyedTtlCache } from '../git/status-cache.js';

const STATUS_CACHE_TTL_MS = 5_000;
type CachedStatus<Status> = { signature: string; status: Status };
type NormalizeDirectory = (directory: string) => string;

const readStatusSignature = (normalizedDirectory: string): string => {
  const dotGit = path.join(normalizedDirectory, '.git');
  let gitDirectory = dotGit;
  try {
    if (!fs.statSync(dotGit).isDirectory()) {
      const pointer = /^gitdir:\s*(.+)$/im.exec(fs.readFileSync(dotGit, 'utf8'));
      if (!pointer?.[1]) {
        return '';
      }
      gitDirectory = path.resolve(normalizedDirectory, pointer[1].trim());
    }
    const index = fs.statSync(path.join(gitDirectory, 'index'));
    const head = fs.statSync(path.join(gitDirectory, 'HEAD'));
    return `${index.mtimeMs}:${index.size}:${head.mtimeMs}:${head.size}`;
  } catch {
    return '';
  }
};

const statusCacheKey = (normalizedDirectory: string, lightMode: boolean): string =>
  `${normalizedDirectory}\u0000${lightMode ? 'light' : 'full'}`;

export const createStatusCache = <Status>({ normalizeDirectory }: { normalizeDirectory: NormalizeDirectory }) => {
  const statusCache = createKeyedTtlCache<CachedStatus<Status>>({ ttlMs: STATUS_CACHE_TTL_MS });

  return {
    async read({
      directory,
      lightMode,
      cache,
      run,
    }: {
      directory: string;
      lightMode: boolean;
      cache: boolean;
      run: () => Promise<Status>;
    }): Promise<Status> {
      const cacheKey = statusCacheKey(directory, lightMode);
      const signatureBeforeRead = cache ? readStatusSignature(directory) : '';
      if (cache && signatureBeforeRead !== '') {
        const cached = statusCache.get(cacheKey);
        if (cached && cached.signature === signatureBeforeRead) {
          return cached.status;
        }
      }
      const result = await run();
      if (cache) {
        const signatureAfterRead = readStatusSignature(directory);
        if (signatureAfterRead !== '' && signatureAfterRead === signatureBeforeRead) {
          statusCache.set(cacheKey, { signature: signatureAfterRead, status: result });
        }
      }
      return result;
    },

    invalidate(directory?: string): void {
      const normalizedDirectory = directory === undefined ? '' : normalizeDirectory(directory).trim();
      if (!normalizedDirectory) {
        statusCache.clear();
        return;
      }
      statusCache.invalidate(statusCacheKey(normalizedDirectory, true));
      statusCache.invalidate(statusCacheKey(normalizedDirectory, false));
    },
  };
};

type CachedStatusOptions = { mode?: string | undefined; cache?: boolean };

export const createCachedStatus = <Status>(
  readStatus: (directory: string, options: { mode?: string | undefined }) => Promise<Status>,
  normalizeDirectory: (directory: string) => string,
) => {
  const cache = createStatusCache<Status>({ normalizeDirectory });
  const getStatus = (directory: string, options: CachedStatusOptions = {}) => cache.read({
    directory: normalizeDirectory(directory),
    lightMode: options.mode === 'light',
    cache: options.cache === true,
    run: () => readStatus(directory, options),
  });
  return { getStatus, invalidateStatusCache: (directory?: string) => cache.invalidate(directory) };
};
