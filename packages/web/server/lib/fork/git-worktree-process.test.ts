import { describe, expect, it } from 'vitest';

import { spawnWorktreeStartCommand } from './git-worktree-process.js';

const collect = (text: string) => new Promise<string>((resolve, reject) => {
  const child = spawnWorktreeStartCommand({ text, directory: process.cwd(), env: process.env });
  let output = '';
  child.stdout.on('data', (chunk) => { output += String(chunk); });
  child.stderr.on('data', (chunk) => { output += String(chunk); });
  child.on('error', reject);
  child.on('close', (code) => {
    if (code === 0) resolve(output);
    else reject(new Error(`exit ${code}: ${output}`));
  });
});

describe('worktree start command', () => {
  it('runs the start script through the platform shell', async () => {
    const output = await collect('echo openchamber-fork-start');
    expect(output).toContain('openchamber-fork-start');
  });
});
