import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCachedStatus } from './git-status-cache.js';

const roots: string[] = [];
const makeRepo = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-status-cache-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, '.git', 'index'), 'index');
  fs.writeFileSync(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('cached status wrapper', () => {
  it('serves cached reads by signature and re-reads after invalidation', async () => {
    const root = makeRepo();
    const readStatus = vi.fn(async (directory: string, options: { mode?: string | undefined }) => `${directory}:${options.mode ?? 'full'}:${readStatus.mock.calls.length}`);
    const cache = createCachedStatus(readStatus, (directory) => directory);

    const first = await cache.getStatus(root, { cache: true, mode: 'full' });
    const second = await cache.getStatus(root, { cache: true, mode: 'full' });
    expect(second).toBe(first);
    expect(readStatus).toHaveBeenCalledTimes(1);

    cache.invalidateStatusCache(root);
    await cache.getStatus(root, { cache: true, mode: 'full' });
    expect(readStatus).toHaveBeenCalledTimes(2);
  });
});
