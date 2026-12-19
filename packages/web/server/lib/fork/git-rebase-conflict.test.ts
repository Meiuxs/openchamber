import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { resolveActiveRebaseHead } from './git-rebase-conflict.js';

const roots: string[] = [];
const makeRoot = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-rebase-head-'));
  roots.push(root);
  return root;
};
const git = { raw: async (_args: string[]) => '' };
const resolveInternalPath = async (repoRoot: string, _git: { raw: (args: string[]) => Promise<string> }, gitPath: string) => path.join(repoRoot, '.git', gitPath);

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('active rebase head fallback', () => {
  it('reads stopped-sha from rebase-merge without REBASE_HEAD', async () => {
    const root = makeRoot();
    const dir = path.join(root, '.git', 'rebase-merge');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'stopped-sha'), '  abc123  \n');

    await expect(resolveActiveRebaseHead(root, git, resolveInternalPath)).resolves.toBe('abc123');
  });

  it('reads original-commit from rebase-apply when stopped-sha is absent', async () => {
    const root = makeRoot();
    const dir = path.join(root, '.git', 'rebase-apply');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'original-commit'), 'def456\n');

    await expect(resolveActiveRebaseHead(root, git, resolveInternalPath)).resolves.toBe('def456');
  });

  it('returns null with no active rebase directory and empty when no commit file exists', async () => {
    const root = makeRoot();
    await expect(resolveActiveRebaseHead(root, git, resolveInternalPath)).resolves.toBeNull();

    fs.mkdirSync(path.join(root, '.git', 'rebase-merge'), { recursive: true });
    await expect(resolveActiveRebaseHead(root, git, resolveInternalPath)).resolves.toBe('');
  });
});
