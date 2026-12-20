import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { runCodeGraphCli, terminateProcessTree } from './cli-run.js';

const runNode = (source: string, timeoutMs = 10_000) => runCodeGraphCli({
  nodeBinary: process.execPath,
  cliPath: '-e',
  args: [source],
  cwd: process.cwd(),
  env: process.env,
  timeoutMs,
});

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('runCodeGraphCli', () => {
  it('returns the exit code of the CLI', async () => {
    const result = await runNode('process.exit(3)');

    expect(result).toEqual({ code: 3, stderr: '' });
  });

  it('kills a CLI that outlives the timeout', async () => {
    const result = await runNode('setTimeout(() => {}, 30000)', 300);

    expect(result.code).toBeNull();
    expect(result.stderr).toContain('timed out');
  });

  it('hides the CLI child window', async () => {
    let windowsHide = false;
    const result = await runCodeGraphCli({
      nodeBinary: process.execPath,
      cliPath: '-e',
      args: ['process.exit(0)'],
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 10_000,
      spawnProcess: (command, args, options) => {
        windowsHide = Boolean(options.windowsHide);
        return spawn(command, args, options);
      },
    });

    expect(result).toEqual({ code: 0, stderr: '' });
    expect(windowsHide).toBe(true);
  });

  it('kills descendant processes spawned by the CLI on timeout', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-cli-tree-'));
    const pidFile = path.join(directory, 'child.pid');
    let childPid = 0;
    try {
      const source = `
        const { spawn } = require('node:child_process');
        const fs = require('node:fs');
        const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)']);
        fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
        setTimeout(() => {}, 30000);
      `;
      const result = await runNode(source, 1_000);
      expect(result.code).toBeNull();
      expect(result.stderr).toContain('timed out');
      childPid = Number((await fs.readFile(pidFile, 'utf8')).trim());
      await vi.waitFor(() => {
        expect(isAlive(childPid)).toBe(false);
      }, { timeout: 5_000 });
    } finally {
      if (childPid > 0 && isAlive(childPid)) terminateProcessTree(childPid);
      await fs.rm(directory, { recursive: true, force: true });
    }
  }, 15_000);
});
