import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { parseJsonFileText } from '../shared/json-values.js';
import { createDbSecretStore, isValidSecretRef, newSecretRef, secretsFilePathOf } from './secrets.js';

const withTemp = async (fn: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-db-secrets-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

describe('secret references', () => {
  test('generates stable random references and validates their shape', () => {
    const first = newSecretRef();
    const second = newSecretRef();
    expect(first).toMatch(/^dbhsec_[a-f0-9]{12}$/);
    expect(second).toMatch(/^dbhsec_[a-f0-9]{12}$/);
    expect(first).not.toBe(second);
    expect(isValidSecretRef(first)).toBe(true);
    expect(isValidSecretRef('dbhsec_ABCDEF012345')).toBe(false);
    expect(isValidSecretRef('dbhsec_short')).toBe(false);
    expect(isValidSecretRef('../dbhsec_0123456789ab')).toBe(false);
    expect(isValidSecretRef('')).toBe(false);
  });
});

describe('file secret store', () => {
  test('round-trips, overwrites and deletes secrets', async () => {
    await withTemp(async (dir) => {
      const dataDir = path.join(dir, 'data');
      const store = createDbSecretStore({ dataDir, useSystem: false });
      expect(store.kind).toBe('file');
      expect(secretsFilePathOf(dataDir)).toBe(path.join(dataDir, 'dbhub-secrets.json'));

      const first = newSecretRef();
      const second = newSecretRef();
      expect(await store.get(first)).toBeNull();
      await store.delete(first);

      await store.set(first, 'alpha');
      await store.set(second, 'beta');
      expect(await store.get(first)).toBe('alpha');
      expect(await store.get(second)).toBe('beta');

      await store.set(first, 'alpha-2');
      expect(await store.get(first)).toBe('alpha-2');

      await store.delete(first);
      expect(await store.get(first)).toBeNull();
      await store.delete(first);
      expect(await store.get(second)).toBe('beta');

      const raw = await readFile(secretsFilePathOf(dataDir), 'utf8');
      const parsed = parseJsonFileText(raw);
      expect(parsed).toEqual({ version: 1, secrets: { [second]: 'beta' } });
    });
  });

  test('writes the store with private permissions and no leftover temp files', async () => {
    await withTemp(async (dir) => {
      const dataDir = path.join(dir, 'data');
      const store = createDbSecretStore({ dataDir, useSystem: false });
      await store.set(newSecretRef(), 'value');
      const entries = await readdir(dataDir);
      expect(entries).toEqual(['dbhub-secrets.json']);
      if (process.platform !== 'win32') {
        expect((await stat(secretsFilePathOf(dataDir))).mode & 0o777).toBe(0o600);
        expect((await stat(dataDir)).mode & 0o777).toBe(0o700);
      }
    });
  });

  test('serializes concurrent writes', async () => {
    await withTemp(async (dir) => {
      const dataDir = path.join(dir, 'data');
      const store = createDbSecretStore({ dataDir, useSystem: false });
      const refs = Array.from({ length: 12 }, () => newSecretRef());
      await Promise.all(refs.map((ref, index) => store.set(ref, `value-${index}`)));
      for (const [index, ref] of refs.entries()) {
        expect(await store.get(ref)).toBe(`value-${index}`);
      }
      const entries = await readdir(dataDir);
      expect(entries.filter((entry) => entry.endsWith('.tmp'))).toEqual([]);
    });
  });

  test('throws on a corrupt store instead of wiping it', async () => {
    await withTemp(async (dir) => {
      const dataDir = path.join(dir, 'data');
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      await chmod(dataDir, 0o700).catch(() => undefined);
      const target = secretsFilePathOf(dataDir);
      await writeFile(target, '{"version":1,"secrets":', 'utf8');
      const store = createDbSecretStore({ dataDir, useSystem: false });

      await expect(store.get(newSecretRef())).rejects.toThrow(/corrupt/i);
      await expect(store.set(newSecretRef(), 'value')).rejects.toThrow(/corrupt/i);
      await expect(store.delete(newSecretRef())).rejects.toThrow(/corrupt/i);
      expect(await readFile(target, 'utf8')).toBe('{"version":1,"secrets":');

      await writeFile(target, JSON.stringify({ version: 2, secrets: {} }), 'utf8');
      await expect(store.get(newSecretRef())).rejects.toThrow(/corrupt/i);
      expect(JSON.parse(await readFile(target, 'utf8'))).toEqual({ version: 2, secrets: {} });
    });
  });

  test('rejects invalid references and ignores missing keys for reads and deletes', async () => {
    await withTemp(async (dir) => {
      const store = createDbSecretStore({ dataDir: dir, useSystem: false });
      await expect(store.set('not-a-ref', 'value')).rejects.toThrow(/reference/i);
      expect(await store.get('not-a-ref')).toBeNull();
      await expect(store.delete('not-a-ref')).resolves.toBeUndefined();
      await expect(store.get('../escape')).resolves.toBeNull();
    });
  });
});

describe('store selection', () => {
  test('uses the file store when the system vault is unavailable or disabled', async () => {
    await withTemp(async (dir) => {
      const disabled = createDbSecretStore({ dataDir: dir, useSystem: false });
      expect(disabled.kind).toBe('file');
      const unsupported = createDbSecretStore({ dataDir: dir, platform: 'aix', env: {} });
      expect(unsupported.kind).toBe('file');
      expect(secretsFilePathOf(dir)).toBe(path.join(dir, 'dbhub-secrets.json'));
    });
  });

  test('uses the system store when the platform vault is available', async () => {
    await withTemp(async (dir) => {
      const store = createDbSecretStore({ dataDir: dir, env: {}, platform: process.platform });
      if (store.kind !== 'system') {
        expect(store.kind).toBe('file');
        return;
      }
      const missing = newSecretRef();
      expect(await store.get(missing)).toBeNull();
      await expect(store.delete(missing)).resolves.toBeUndefined();
    });
  });
});
