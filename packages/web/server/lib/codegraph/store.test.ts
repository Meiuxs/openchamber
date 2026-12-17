import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createCodeGraphDecisionStore } from './store.js';

const tempDirs: string[] = [];

const makeStorePath = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'codegraph-store-'));
  tempDirs.push(directory);
  return path.join(directory, 'codegraph-decisions.json');
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('code graph decision store', () => {
  it('does not keep decisions in memory after the file is gone', () => {
    const storePath = makeStorePath();
    const store = createCodeGraphDecisionStore(storePath);

    store.write('/project', 'skipped');
    fs.rmSync(storePath);
    expect(store.read('/project')).toBeNull();

    store.write('/other', 'indexed');
    fs.rmSync(storePath);
    expect(store.read('/project')).toBeNull();
    expect(store.read('/other')).toBeNull();
  });

  it('clears one decision without touching the others', () => {
    const storePath = makeStorePath();
    const store = createCodeGraphDecisionStore(storePath);

    store.write('/one', 'indexed');
    store.write('/two', 'skipped');
    store.clear('/one');

    expect(store.read('/one')).toBeNull();
    expect(store.read('/two')).toBe('skipped');
  });
});
