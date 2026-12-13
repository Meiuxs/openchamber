import { getGitLog } from '@/lib/gitApi';
import type { GitLogEntry } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';

type RecentCommitsReader = (directory: string, limit: number) => Promise<GitLogEntry[]>;

const CACHE_TTL_MS = 15_000;

const cache = new Map<string, { at: number; entries: GitLogEntry[] }>();
const inFlight = new Map<string, Promise<GitLogEntry[]>>();

const logKey = (directory: string, branch: string | null, limit: number): string =>
  JSON.stringify([getRuntimeKey(), directory, branch, limit]);

const readFromGit: RecentCommitsReader = async (directory, limit) => {
  const response = await getGitLog(directory, { maxCount: limit });
  return response.all.slice(0, limit);
};

export const readRecentCommits = async (
  directory: string,
  branch: string | null,
  limit: number,
  force = false,
  reader: RecentCommitsReader = readFromGit,
): Promise<GitLogEntry[]> => {
  const key = logKey(directory, branch, limit);
  if (!force) {
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.entries;
  }

  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = (async (): Promise<GitLogEntry[]> => {
    const entries = await reader(directory, limit);
    cache.set(key, { at: Date.now(), entries });
    return entries;
  })();

  inFlight.set(key, request);
  try {
    return await request;
  } finally {
    inFlight.delete(key);
  }
};
