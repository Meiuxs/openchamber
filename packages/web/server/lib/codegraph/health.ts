import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import type { CodeGraphIndexHealth } from './contracts.js';
import { codegraphIndexDirectory } from './index-location.js';
import { CODEGRAPH_HEALTH_TIMEOUT_MS } from './version.js';

export type HealthRun = (
  args: string[],
  root: string,
) => Promise<{ code: number | null; stdout: string; stderr: string }>;

const healthSchema = z.object({
  initialized: z.boolean().optional(),
  version: z.string().optional(),
  indexVersion: z.string().optional(),
  fileCount: z.number().optional(),
  nodeCount: z.number().optional(),
  edgeCount: z.number().optional(),
  lastIndexed: z.string().optional(),
  stale: z.boolean().optional(),
  indexStale: z.boolean().optional(),
  index: z.object({
    builtWithVersion: z.string().optional(),
    reindexRecommended: z.boolean().optional(),
  }).passthrough().optional(),
  skippedFiles: z.array(z.union([
    z.string(),
    z.object({ path: z.string() }).transform((entry) => entry.path),
  ])).optional(),
}).passthrough();

const parseHealth = (text: string): z.infer<typeof healthSchema> | null => {
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  try {
    const parsed = healthSchema.safeParse(JSON.parse(text.slice(start)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

const TIMED_OUT = Symbol('timed-out');

const withTimeout = <Value>(promise: Promise<Value>, timeoutMs: number): Promise<Value | typeof TIMED_OUT> => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
  promise.then(
    (value) => {
      clearTimeout(timer);
      resolve(value);
    },
    () => {
      clearTimeout(timer);
      resolve(TIMED_OUT);
    },
  );
});

const skippedPaths = (parsed: z.infer<typeof healthSchema>): string[] => parsed.skippedFiles ?? [];

export type DirectorySizeOptions = { maxEntries?: number };

export const directorySize = async (
  root: string,
  { maxEntries = 50_000 }: DirectorySizeOptions = {},
): Promise<number | null> => {
  let entries = 0;
  let total = 0;
  const pending = [root];
  try {
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current) break;
      const dirents = await fs.readdir(current, { withFileTypes: true });
      for (const dirent of dirents) {
        entries += 1;
        if (entries > maxEntries) return null;
        const target = path.join(current, dirent.name);
        if (dirent.isDirectory()) {
          pending.push(target);
        } else if (dirent.isFile()) {
          total += (await fs.stat(target)).size;
        }
      }
    }
    return total;
  } catch {
    return null;
  }
};

export const probeIndexHealth = async ({
  root,
  run,
  now = Date.now,
  timeoutMs = CODEGRAPH_HEALTH_TIMEOUT_MS,
}: {
  root: string;
  run: HealthRun;
  now?: () => number;
  timeoutMs?: number;
}): Promise<CodeGraphIndexHealth | null> => {
  const answer = await withTimeout(run(['status', '--json', root], root), timeoutMs);
  if (answer === TIMED_OUT || !answer || answer.code !== 0) return null;

  const parsed = parseHealth(answer.stdout);
  if (!parsed) return null;

  const stale = parsed.stale ?? parsed.indexStale ?? parsed.index?.reindexRecommended ?? null;

  return {
    probedAt: now(),
    initialized: parsed.initialized ?? null,
    indexVersion: parsed.indexVersion ?? parsed.index?.builtWithVersion ?? parsed.version ?? null,
    stale,
    fileCount: parsed.fileCount ?? null,
    nodeCount: parsed.nodeCount ?? null,
    edgeCount: parsed.edgeCount ?? null,
    lastIndexed: parsed.lastIndexed ?? null,
    skippedFiles: skippedPaths(parsed),
    sizeBytes: await directorySize(codegraphIndexDirectory(root)),
  };
};
