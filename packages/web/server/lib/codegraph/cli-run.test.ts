import { describe, expect, it } from 'vitest';

import { runCodeGraphCli } from './cli-run.js';

const runNode = (source: string, timeoutMs = 10_000) => runCodeGraphCli({
  nodeBinary: process.execPath,
  cliPath: '-e',
  args: [source],
  cwd: process.cwd(),
  env: process.env,
  timeoutMs,
});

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
});
