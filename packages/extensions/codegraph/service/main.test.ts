import { describe, expect, test } from 'bun:test';

import { runCodeGraph } from './main';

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
