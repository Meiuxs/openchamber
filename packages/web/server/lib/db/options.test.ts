import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { DBHUB_OPTION_DEFAULTS, readDbhubOptions, writeDbhubOptions } from './options.js';

const dirs: string[] = [];

const tempEnv = async (): Promise<NodeJS.ProcessEnv> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'oc-dbhub-options-'));
  dirs.push(dir);
  return { ...process.env, OPENCHAMBER_DATA_DIR: dir };
};

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

test('missing options use defaults and valid options round-trip', async () => {
  const env = await tempEnv();
  expect(await readDbhubOptions(env)).toEqual(DBHUB_OPTION_DEFAULTS);

  const saved = await writeDbhubOptions({ defaultMaxRows: 50, exportDir: 'custom-export', announceAccessPolicy: false }, env);
  expect(saved.ok).toBe(true);
  expect(await readDbhubOptions(env)).toEqual({ defaultMaxRows: 50, exportDir: 'custom-export', announceAccessPolicy: false });
});

test('an unwritable export directory refuses the save without changing stored options', async () => {
  const env = await tempEnv();
  const saved = await writeDbhubOptions({ ...DBHUB_OPTION_DEFAULTS, defaultMaxRows: 25 }, env);
  expect(saved.ok).toBe(true);

  const blockerBase = await mkdtemp(path.join(os.tmpdir(), 'oc-dbhub-options-file-'));
  dirs.push(blockerBase);
  const blocker = path.join(blockerBase, 'blocker');
  await import('node:fs/promises').then((fs) => fs.writeFile(blocker, 'x'));
  const refused = await writeDbhubOptions({ ...DBHUB_OPTION_DEFAULTS, exportDir: path.join(blocker, 'sub') }, env);
  expect(refused.ok).toBe(false);
  expect((await readDbhubOptions(env)).defaultMaxRows).toBe(25);
});
