import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { dbConfigPathOf } from './db-execute.js';

const withDir = async (fn: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-resolve-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const seedProject = async (dir: string, name: string, command: string[], toml: string) => {
  await mkdir(path.join(dir, '.opencode'), { recursive: true });
  await writeFile(path.join(dir, '.opencode', 'opencode.json'), JSON.stringify({
    mcp: { servers: { [name]: { type: 'local', command } } },
  }), 'utf8');
  if (toml) await writeFile(toml, '[[sources]]\nid = "default"\ndsn = "sqlite:///x"\n', 'utf8');
};

describe('dbConfigPathOf', () => {
  test('resolves a --config inside the project dbhub directory for the same alias', async () => {
    await withDir(async (dir) => {
      const toml = path.join(dir, '.opencode', 'dbhub', 'dbhub-orders.toml');
      await mkdir(path.dirname(toml), { recursive: true });
      await writeFile(toml, '[[sources]]\nid = "default"\ndsn = "sqlite:///x"\n', 'utf8');
      await seedProject(dir, 'dbhub-orders', ['npx', '-y', '@bytebase/dbhub', '--config', toml, '--transport', 'stdio'], toml);
      expect(await dbConfigPathOf(dir, 'orders')).toBe(await realpath(toml));
    });
  });

  test('falls back to the project dbhub directory when there is no entry', async () => {
    await withDir(async (dir) => {
      const toml = path.join(dir, '.opencode', 'dbhub', 'dbhub-legacy-only.toml');
      await mkdir(path.dirname(toml), { recursive: true });
      await writeFile(toml, 'x', 'utf8');
      expect(await dbConfigPathOf(dir, 'legacy-only')).toBe(await realpath(toml));
    });
  });

  test('rejects a non-dbhub entry or relative config even when a legacy file exists', async () => {
    await withDir(async (dir) => {
      const legacy = path.join(dir, '.opencode', 'dbhub', 'dbhub-orders.toml');
      await mkdir(path.dirname(legacy), { recursive: true });
      await writeFile(legacy, 'x', 'utf8');
      await seedProject(dir, 'dbhub-orders', ['node', 'other.js', '--config', path.join(dir, 'x.toml')], '');
      expect(await dbConfigPathOf(dir, 'orders')).toBeNull();

      await seedProject(dir, 'dbhub-orders', ['npx', '-y', '@bytebase/dbhub', '--config', 'relative.toml'], '');
      expect(await dbConfigPathOf(dir, 'orders')).toBeNull();
    });
  });

  test('rejects a missing, mismatched, or out-of-scope --config file', async () => {
    await withDir(async (dir) => {
      const gone = path.join(dir, '.opencode', 'dbhub', 'dbhub-orders.toml');
      await seedProject(dir, 'dbhub-orders', ['npx', '-y', '@bytebase/dbhub', '--config', gone], '');
      expect(await dbConfigPathOf(dir, 'orders')).toBeNull();

      const outside = path.join(dir, 'outside.toml');
      await writeFile(outside, 'x', 'utf8');
      await seedProject(dir, 'dbhub-orders', ['npx', '-y', '@bytebase/dbhub', '--config', outside], '');
      expect(await dbConfigPathOf(dir, 'orders')).toBeNull();

      const other = path.join(dir, '.opencode', 'dbhub', 'dbhub-other.toml');
      await mkdir(path.dirname(other), { recursive: true });
      await writeFile(other, 'x', 'utf8');
      await seedProject(dir, 'dbhub-orders', ['npx', '-y', '@bytebase/dbhub', '--config', other], '');
      expect(await dbConfigPathOf(dir, 'orders')).toBeNull();
    });
  });

  test('rejects a relative project directory', async () => {
    expect(await dbConfigPathOf('relative', 'orders')).toBeNull();
  });
});
