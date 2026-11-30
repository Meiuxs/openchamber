import { describe, expect, it, vi } from 'vitest';

import { assertRegistryHosts, redactAuth, resolveNpmCommand, runNpm, windowsShellArgs } from './npm-runner.js';

const windowsEnv = {
  PATH: 'C:\\Windows\\System32;C:\\Program Files\\nodejs',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
};

const npmShim = 'C:\\Program Files\\nodejs\\npm.CMD';

describe('resolveNpmCommand', () => {
  it('runs the Windows shim through cmd.exe', () => {
    const resolved = resolveNpmCommand({
      platform: 'win32',
      env: windowsEnv,
      exists: (candidate) => candidate.toLowerCase() === npmShim.toLowerCase(),
    });

    expect(resolved).toEqual({
      command: 'C:\\Windows\\System32\\cmd.exe',
      prefixArgs: ['/d', '/s', '/c', npmShim],
      viaShell: true,
    });
  });

  it('spawns npm directly on POSIX', () => {
    const resolved = resolveNpmCommand({
      platform: 'linux',
      env: { PATH: '/usr/local/bin:/usr/bin' },
      exists: (candidate) => candidate === '/usr/bin/npm',
    });

    expect(resolved).toEqual({ command: 'npm', prefixArgs: [], viaShell: false });
  });

  it('returns null when npm is not on PATH', () => {
    expect(resolveNpmCommand({ platform: 'win32', env: windowsEnv, exists: () => false })).toBeNull();
    expect(resolveNpmCommand({ platform: 'linux', env: { PATH: '/usr/bin' }, exists: () => false })).toBeNull();
  });
});

describe('windowsShellArgs', () => {
  it('quotes the shim and every argument so a path with spaces survives cmd.exe', () => {
    expect(windowsShellArgs(['/d', '/s', '/c'], npmShim, ['--registry=https://mirror.example/'])).toEqual([
      '/d',
      '/s',
      '/c',
      '""C:\\Program Files\\nodejs\\npm.CMD" "--registry=https://mirror.example/""',
    ]);
  });

  it('quotes arguments that carry cmd metacharacters', () => {
    const line = windowsShellArgs(['/d', '/s', '/c'], npmShim, ['--prefix=C:\\a&b', '--name=ca^re', '--tag=%PATH%']).at(-1) ?? '';
    expect(line).toContain('"--prefix=C:\\a&b"');
    expect(line).toContain('"--name=ca^re"');
    expect(line).toContain('"--tag=%PATH%"');
  });
});

describe('redactAuth', () => {
  it('removes tokens and passwords from log lines', () => {
    expect(redactAuth('//registry.example/:_authToken=secret-token')).not.toContain('secret-token');
    expect(redactAuth('//registry.example/:_auth=base64-secret')).not.toContain('base64-secret');
    expect(redactAuth('//registry.example/:password=plain-secret')).not.toContain('plain-secret');
    expect(redactAuth('Authorization: Bearer abc.def.ghi')).not.toContain('abc.def.ghi');
  });

  it('leaves ordinary log lines alone', () => {
    expect(redactAuth('http fetch GET 200 https://mirror.example/@colbymchenry/codegraph')).toBe(
      'http fetch GET 200 https://mirror.example/@colbymchenry/codegraph',
    );
  });
});

describe('assertRegistryHosts', () => {
  const mirror = 'https://mirror.example/';

  it('accepts requests that only touch the mirror host', () => {
    const lines = [
      'http fetch GET 200 https://mirror.example/@colbymchenry%2fcodegraph 42ms',
      'http fetch GET 200 https://mirror.example/@colbymchenry/codegraph/-/codegraph-1.6.7.tgz 12ms',
    ];

    expect(assertRegistryHosts(lines, mirror)).toBe(true);
  });

  it('rejects any request that leaves the mirror host', () => {
    const lines = [
      'http fetch GET 200 https://mirror.example/@colbymchenry%2fcodegraph 42ms',
      'http fetch GET 200 https://registry.npmjs.org/@colbymchenry/codegraph 8ms',
    ];

    expect(assertRegistryHosts(lines, mirror)).toBe(false);
  });

  it('ignores lines that are not npm fetches', () => {
    expect(assertRegistryHosts(['added 3 packages in 2s'], mirror)).toBe(true);
  });
});

const spawnNpm = { command: process.execPath, prefixArgs: [], viaShell: false };
const sleeper = ['-e', 'setTimeout(() => {}, 30000)'];

describe('runNpm', () => {
  it('streams output lines', async () => {
    const lines: string[] = [];
    const result = await runNpm({
      npm: spawnNpm,
      args: ['-e', 'console.log("first"); console.error("second")'],
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 10_000,
      onLine: (line) => lines.push(line),
    });

    expect(result).toEqual({ code: 0, cancelled: false, timedOut: false });
    expect(lines).toContain('first');
    expect(lines).toContain('second');
  });

  it('kills the process when the signal aborts', async () => {
    const controller = new AbortController();
    const result = await runNpm({
      npm: spawnNpm,
      args: ['-e', 'console.log("started"); setTimeout(() => {}, 30000)'],
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 30_000,
      onLine: (line) => {
        if (line === 'started') controller.abort();
      },
      signal: controller.signal,
    });

    expect(result.cancelled).toBe(true);
    expect(result.timedOut).toBe(false);
  });

  it('kills the process when the timeout elapses', async () => {
    const result = await runNpm({
      npm: spawnNpm,
      args: sleeper,
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 200,
      onLine: vi.fn(),
    });

    expect(result.timedOut).toBe(true);
    expect(result.cancelled).toBe(false);
  });

  it('reports a missing command without throwing', async () => {
    const result = await runNpm({
      npm: { command: 'definitely-not-a-real-npm-binary', prefixArgs: [], viaShell: false },
      args: ['--version'],
      cwd: process.cwd(),
      env: process.env,
      timeoutMs: 5_000,
      onLine: vi.fn(),
    });

    expect(result.code).toBeNull();
    expect(result.cancelled).toBe(false);
    expect(result.timedOut).toBe(false);
  });
});
