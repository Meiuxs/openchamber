import { describe, expect, test } from 'bun:test';

import { isTestPath, runCodeGraph } from './main';

describe('runCodeGraph', () => {
  test('disables CodeGraph telemetry for every child process', async () => {
    const answer = await runCodeGraph(
      { nodeBinary: process.execPath, cliPath: '-e' },
      ['process.stdout.write(process.env.CODEGRAPH_TELEMETRY ?? "unset")'],
      10_000,
    );

    expect(answer.failed).toBe(false);
    expect(answer.stdout).toBe('0');
  });
});

describe('isTestPath', () => {
  test('matches test directories and names on Windows paths', () => {
    expect(isTestPath('src\\tests\\add.ts')).toBe(true);
    expect(isTestPath('src\\math.test.ts')).toBe(true);
    expect(isTestPath('src\\utils\\add.ts')).toBe(false);
  });
});
