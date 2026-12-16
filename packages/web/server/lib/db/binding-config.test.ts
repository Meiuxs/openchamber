import { describe, expect, test } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { primaryConfigPathOf, readPrimaryBinding, writePrimaryBinding } from './binding-config.js';

const withDir = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-primary-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const seedToml = async (dir: string, alias = 'orders'): Promise<void> => {
  await mkdir(path.join(dir, '.opencode', 'dbhub'), { recursive: true });
  await writeFile(path.join(dir, '.opencode', 'dbhub', `dbhub-${alias}.toml`), 'x', 'utf8');
};

describe('primary binding', () => {
  test('round-trips a valid alias', async () => {
    await withDir(async (dir) => {
      await seedToml(dir);
      expect(await writePrimaryBinding(dir, 'orders')).toEqual({ ok: true, alias: 'orders' });
      expect(await readPrimaryBinding(dir)).toBe('orders');
      expect(primaryConfigPathOf(dir)).toBe(path.join(dir, '.opencode', 'dbhub', 'primary.json'));
    });
  });

  test('rejects a missing toml and an invalid slug', async () => {
    await withDir(async (dir) => {
      expect((await writePrimaryBinding(dir, 'orders')).ok).toBe(false);
      await seedToml(dir);
      expect((await writePrimaryBinding(dir, '../etc')).ok).toBe(false);
    });
  });

  test('clears and tolerates corruption', async () => {
    await withDir(async (dir) => {
      await seedToml(dir);
      const target = primaryConfigPathOf(dir);
      if (target === null) throw new Error('expected a primary config path for an absolute directory');
      await writeFile(target, 'not json', 'utf8');
      expect(await readPrimaryBinding(dir)).toBeNull();
      expect(await writePrimaryBinding(dir, null)).toEqual({ ok: true, alias: null });
      expect(await readPrimaryBinding(dir)).toBeNull();
    });
  });

  test('accepts a shared pointer MCP entry as the primary binding', async () => {
    await withDir(async (dir) => {
      await mkdir(path.join(dir, '.opencode'), { recursive: true });
      const configPath = path.join(dir, '.opencode', 'opencode.json');
      await writeFile(configPath, JSON.stringify({
        mcp: {
          servers: {
            'dbhub-orders': {
              type: 'local',
              command: ['npx', '-y', '@bytebase/dbhub@latest', '--config', '/data/orders.readonly.toml', '--transport', 'stdio'],
            },
          },
        },
      }), 'utf8');
      expect(await writePrimaryBinding(dir, 'orders')).toEqual({ ok: true, alias: 'orders' });
      expect(await readPrimaryBinding(dir)).toBe('orders');

      await writeFile(configPath, JSON.stringify({ mcp: { servers: {} } }), 'utf8');
      expect(await readPrimaryBinding(dir)).toBeNull();
    });
  });

  test('reads null for a primary alias whose binding is gone', async () => {
    await withDir(async (dir) => {
      await seedToml(dir);
      await writePrimaryBinding(dir, 'orders');
      await rm(path.join(dir, '.opencode', 'dbhub', 'dbhub-orders.toml'));
      await writeFile(path.join(dir, '.opencode', 'opencode.json'), JSON.stringify({ mcp: { servers: {} } }), 'utf8');
      expect(await readPrimaryBinding(dir)).toBeNull();
    });
  });

  test('returns null for a non-absolute directory', async () => {
    expect(primaryConfigPathOf('relative/project')).toBeNull();
    expect(await readPrimaryBinding('relative/project')).toBeNull();
  });
});
