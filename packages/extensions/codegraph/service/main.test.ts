import { describe, expect, test } from 'bun:test';
import { execFile } from 'node:child_process';

import { isTestPath, runCodeGraph } from './main';

describe('runCodeGraph', () => {
  test('disables CodeGraph telemetry and hides the child window for every process', async () => {
    let windowsHide = false;
    const answer = await runCodeGraph(
      { nodeBinary: process.execPath, cliPath: '-e' },
      ['process.stdout.write(process.env.CODEGRAPH_TELEMETRY ?? "unset")'],
      10_000,
      undefined,
      (command, args, options, callback) => {
        windowsHide = options.windowsHide;
        return execFile(command, args, options, callback);
      },
    );

    expect(answer.failed).toBe(false);
    expect(answer.stdout).toBe('0');
    expect(windowsHide).toBe(true);
  });
});

describe('isTestPath', () => {
  test('matches test directories and names on Windows paths', () => {
    expect(isTestPath('src\\tests\\add.ts')).toBe(true);
    expect(isTestPath('src\\math.test.ts')).toBe(true);
    expect(isTestPath('src\\utils\\add.ts')).toBe(false);
  });
});
