import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { probeDbhubConnection } from './dbhub-probe.js';

test('a probe removes its temporary config directory after a startup failure', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'oc-probe-root-'));
  const empty = await mkdtemp(path.join(os.tmpdir(), 'oc-no-npx-'));
  const previousPath = process.env.PATH;
  const previousTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  process.env.PATH = empty;
  process.env.TEMP = root;
  process.env.TMP = root;
  process.env.TMPDIR = root;
  try {
    const result = await probeDbhubConnection({
      toml: '[sources.orders]\nkind = "postgres"\n',
      dbhubVersion: 'latest',
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.kind).toBe('startup');
    expect(await readdir(root)).toEqual([]);
  } finally {
    process.env.PATH = previousPath;
    if (previousTemp.TEMP === undefined) delete process.env.TEMP;
    else process.env.TEMP = previousTemp.TEMP;
    if (previousTemp.TMP === undefined) delete process.env.TMP;
    else process.env.TMP = previousTemp.TMP;
    if (previousTemp.TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTemp.TMPDIR;
    await rm(empty, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});
