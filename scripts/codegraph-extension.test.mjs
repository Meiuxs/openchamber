import { afterEach, describe, expect, test } from 'bun:test';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createService, installRoots, locateCodeGraph, managedInstallRoots, runCodeGraph } from '../packages/extensions/codegraph/service/main.ts';

const TOKEN = 'service-token';
const directories = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const fixture = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-extension-'));
  directories.push(directory);
  return directory;
};

const start = async (deps) => {
  const server = createService(TOKEN, deps);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    base: `http://127.0.0.1:${port}`,
    call: async (route, params = {}) => {
      const query = new URLSearchParams(params).toString();
      const response = await fetch(`http://127.0.0.1:${port}${route}${query ? `?${query}` : ''}`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      return { status: response.status, body: await response.json() };
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const ANSWER = {
  status: { initialized: true, nodeCount: 6, fileCount: 2 },
  query: [{ node: { name: 'add', kind: 'function', filePath: 'src/math.ts', startLine: 1, endLine: 1, signature: '(a: number, b: number)', isExported: true, language: 'typescript' } }],
  graph: { symbol: 'add', callers: [{ name: 'use', kind: 'function', filePath: 'src/math.ts', startLine: 2 }], callees: [] },
  impact: { symbol: 'add', depth: 2, nodeCount: 4, edgeCount: 3, affected: [{ name: 'use', kind: 'function', filePath: 'src/math.ts', startLine: 2 }] },
  node: {
    node: { name: 'add', kind: 'function', filePath: 'src/math.ts', startLine: 1, endLine: 1, signature: '(a: number, b: number)' },
    source: 'export const add = (a: number, b: number) => a + b;',
    callers: [{ name: 'use', kind: 'function', filePath: 'src/math.ts', startLine: 2 }],
    callees: [],
  },
  cycles: [['src/a.ts', 'src/b.ts']],
  implementations: [{ name: 'Circle', kind: 'class', filePath: 'src/shape.ts', startLine: 5 }],
  files: [{ path: 'src/math.ts' }, { path: 'src/math.test.ts' }],
};

const fakeRun = async (_command, args) => {
  const [subcommand] = args;
  if (subcommand === 'status') return { failed: false, stdout: JSON.stringify(ANSWER.status), stderr: '' };
  if (subcommand === 'query') return { failed: false, stdout: JSON.stringify(ANSWER.query), stderr: '' };
  if (subcommand === 'callers') return { failed: false, stdout: JSON.stringify({ symbol: 'add', callers: ANSWER.graph.callers }), stderr: '' };
  if (subcommand === 'callees') return { failed: false, stdout: JSON.stringify({ symbol: 'add', callees: [] }), stderr: '' };
  if (subcommand === 'impact') return { failed: false, stdout: JSON.stringify(ANSWER.impact), stderr: '' };
  if (subcommand === 'node') {
    return {
      failed: false,
      stdout: [
        '**add** (function)',
        '',
        '**Location:** src/math.ts:1',
        '**Signature:** `(a: number, b: number)`',
        '',
        '```typescript',
        '1\texport const add = (a: number, b: number) => a + b;',
        '```',
        '',
        '**Trail — codegraph_node any of these to follow it (no Read needed)**',
        '**Called by ←** use (src/math.ts:2)',
        '**Calls →** sum (src/math.ts:9)',
      ].join('\n'),
      stderr: '',
    };
  }
  if (subcommand === 'cycles') return { failed: true, stdout: JSON.stringify(ANSWER.cycles), stderr: '' };
  if (subcommand === 'implementations') return { failed: false, stdout: JSON.stringify(ANSWER.implementations), stderr: '' };
  if (subcommand === 'files') return { failed: false, stdout: JSON.stringify(ANSWER.files), stderr: '' };
  return { failed: true, stdout: '', stderr: 'unknown command' };
};

const fakeLocate = () => ({ nodeBinary: 'node', cliPath: '/fake/codegraph.js' });

describe('installRoots', () => {
  test('prefers user-scoped installs on Windows and drops blank values', () => {
    expect(installRoots('win32', { LOCALAPPDATA: 'C:\\Local', APPDATA: 'C:\\Roaming', ProgramData: 'C:\\ProgramData', ProgramFiles: 'C:\\Program Files' }, 'C:\\Users\\u')).toEqual([
      'C:\\Local',
      path.join('C:\\Roaming', 'npm'),
      'C:\\ProgramData',
      'C:\\Program Files',
      path.join('C:\\Program Files', 'nodejs'),
      path.join('C:\\Local', 'pnpm', 'global'),
      path.join('C:\\Users\\u', '.bun', 'install', 'global', 'node_modules'),
    ]);
    expect(installRoots('win32', { ProgramData: '  ' }, '')).toEqual([]);
  });

  test('covers the system-wide locations on POSIX hosts', () => {
    expect(installRoots('linux', {}, '/home/u')).toEqual([
      path.join('/home/u', '.codegraph'),
      path.join('/home/u', '.local', 'share'),
      path.join('/home/u', '.local', 'lib'),
      path.join('/home/u', '.npm-global', 'lib'),
      '/usr/local/lib',
      '/usr/lib',
      '/opt',
      path.join('/home/u', '.bun', 'install', 'global', 'node_modules'),
      path.join('/home/u', '.local', 'share', 'pnpm', 'global'),
      path.join('/home/u', '.volta', 'tools', 'image', 'packages', '@colbymchenry', 'codegraph', 'lib', 'node_modules'),
    ]);
    expect(installRoots('linux', {}, '')).toEqual(['/usr/local/lib', '/usr/lib', '/opt']);
    expect(installRoots('linux', { CODEGRAPH_INSTALL_DIR: '/srv/cg' }, '/home/u')[0]).toBe('/srv/cg');
    expect(installRoots('win32', { CODEGRAPH_INSTALL_DIR: 'C:\\cg', LOCALAPPDATA: 'C:\\Local' }, '')[0]).toBe('C:\\cg');
  });
});

describe('locateCodeGraph', () => {
  test('uses an explicit CLI override first', () => {
    expect(locateCodeGraph('linux', { OPENCHAMBER_CODEGRAPH_CLI: '/custom/cli.js' }, '/home/u', (candidate) => candidate === '/custom/cli.js'))
      .toEqual({ nodeBinary: 'node', cliPath: '/custom/cli.js' });
  });

  test('finds the per-user launcher, then an npm prefix', () => {
    const launcher = path.join('/home/u', '.local', 'share', 'codegraph', 'current', 'lib', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph('linux', {}, '/home/u', (candidate) => candidate === launcher)).toEqual({ nodeBinary: 'node', cliPath: launcher });
    const npm = path.join('/usr/local/lib', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph('linux', {}, '/home/u', (candidate) => candidate === npm)).toEqual({ nodeBinary: 'node', cliPath: npm });
  });

  test('finds the standalone installer bundle on POSIX', () => {
    const bundle = path.join('/home/u', '.codegraph', 'current', 'lib', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph('linux', {}, '/home/u', (candidate) => candidate === bundle)).toEqual({ nodeBinary: 'node', cliPath: bundle });
    const relocated = path.join('/srv/cg', 'current', 'lib', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph('darwin', { CODEGRAPH_INSTALL_DIR: '/srv/cg' }, '/home/u', (candidate) => candidate === relocated))
      .toEqual({ nodeBinary: 'node', cliPath: relocated });
  });

  test('honours OPENCHAMBER_NODE_BINARY and reports absence', () => {
    expect(locateCodeGraph('linux', { OPENCHAMBER_NODE_BINARY: '/opt/node22/bin/node', OPENCHAMBER_CODEGRAPH_CLI: '/c.js' }, '', (candidate) => candidate === '/c.js'))
      .toEqual({ nodeBinary: '/opt/node22/bin/node', cliPath: '/c.js' });
    expect(locateCodeGraph('linux', {}, '/home/u', () => false)).toBeNull();
  });

  test('finds a distro npm prefix without PATH (UOS/Kylin apt npm installs under /usr)', () => {
    const npm = path.join('/usr/lib', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph('linux', {}, '/home/u', (candidate) => candidate === npm)).toEqual({ nodeBinary: 'node', cliPath: npm });
  });

  test('finds a user npm prefix created without sudo', () => {
    const npmGlobal = path.join('/home/u', '.npm-global', 'lib', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph('linux', {}, '/home/u', (candidate) => candidate === npmGlobal)).toEqual({ nodeBinary: 'node', cliPath: npmGlobal });
    const localPrefix = path.join('/home/u', '.local', 'lib', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph('linux', {}, '/home/u', (candidate) => candidate === localPrefix)).toEqual({ nodeBinary: 'node', cliPath: localPrefix });
  });

  test('derives the npm prefix from a codegraph shim on PATH', () => {
    const shim = path.join('/usr/bin', 'codegraph');
    const npm = path.join('/usr/lib', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph(
      'linux',
      { PATH: ['/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter) },
      '/home/u',
      (candidate) => candidate === npm,
      (candidate) => {
        if (candidate === shim) return npm;
        throw new Error('missing');
      },
    )).toEqual({ nodeBinary: 'node', cliPath: npm });
  });

  test('finds a custom npm prefix through a non-symlinked bin shim', () => {
    const shim = path.join('/custom/bin', 'codegraph');
    const npm = path.join('/custom/lib', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    expect(locateCodeGraph(
      'linux',
      { PATH: '/custom/bin' },
      '/home/u',
      (candidate) => candidate === npm,
      (candidate) => {
        if (candidate === shim) return shim;
        throw new Error('missing');
      },
    )).toEqual({ nodeBinary: 'node', cliPath: npm });
  });
});

describe('managedInstallRoots', () => {
  const root = path.join('/data', 'tools', 'codegraph');
  const versionsDir = path.join(root, 'versions');

  test('puts the pointer first and the remaining installs newest first', () => {
    expect(managedInstallRoots(
      root,
      (candidate) => (candidate === versionsDir ? ['1.6.3', '1.6.7', 'junk', '1.10.0'] : []),
      (candidate) => (candidate === path.join(root, 'current.json') ? '{"version":"1.6.3"}' : null),
    )).toEqual([
      path.join(versionsDir, '1.6.3'),
      path.join(versionsDir, '1.10.0'),
      path.join(versionsDir, '1.6.7'),
    ]);
  });

  test('falls back to the newest install when the pointer is damaged', () => {
    expect(managedInstallRoots(
      root,
      () => ['1.6.3', '1.6.7'],
      () => 'not json',
    )).toEqual([path.join(versionsDir, '1.6.7'), path.join(versionsDir, '1.6.3')]);
  });

  test('ignores an empty root and a missing versions directory', () => {
    expect(managedInstallRoots('', () => ['1.6.7'], () => null)).toEqual([]);
    expect(managedInstallRoots(root, () => [], () => null)).toEqual([]);
  });

  test('locateCodeGraph finds the OpenChamber-managed copy', async () => {
    const base = await fixture();
    const cli = path.join(base, 'versions', '1.6.7', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    await fs.mkdir(path.dirname(cli), { recursive: true });
    await fs.writeFile(cli, 'cli');
    await fs.writeFile(path.join(base, 'current.json'), JSON.stringify({ version: '1.6.7', prefix: 'versions/1.6.7' }));

    expect(locateCodeGraph(
      'linux',
      { OPENCHAMBER_CODEGRAPH_MANAGED_ROOT: base },
      '/home/u',
      (candidate) => fsSync.existsSync(candidate),
    )).toEqual({ nodeBinary: 'node', cliPath: cli });
  });
});

describe('codegraph extension service', () => {
  test('reports index status, search hits, the call graph and impact', async () => {
    const directory = await fixture();
    const service = await start({ locate: fakeLocate, run: fakeRun });
    try {
      const status = await service.call('/status', { directory });
      expect(status.status).toBe(200);
      expect(status.body.data).toEqual({ availability: 'ready', initialized: true, nodeCount: 6, fileCount: 2 });

      const hits = await service.call('/query', { directory, search: 'add' });
      expect(hits.status).toBe(200);
      expect(hits.body.data[0]).toMatchObject({ name: 'add', kind: 'function', isExported: true, signature: '(a: number, b: number)' });

      const graph = await service.call('/graph', { directory, symbol: 'add' });
      expect(graph.body.data.callers).toEqual([{ name: 'use', kind: 'function', filePath: 'src/math.ts', startLine: 2 }]);
      expect(graph.body.data.callees).toEqual([]);

      const impact = await service.call('/impact', { directory, symbol: 'add' });
      expect(impact.body.data).toMatchObject({ depth: 2, nodeCount: 4, edgeCount: 3 });
      expect(impact.body.data.affected).toHaveLength(1);
    } finally {
      await service.close();
    }
  });

  test('separates no-cli, not-indexed and CLI failures', async () => {
    const directory = await fixture();

    const noCli = await start({ locate: () => null, run: fakeRun });
    try {
      const status = await noCli.call('/status', { directory });
      expect(status.status).toBe(200);
      expect(status.body).toEqual({ ok: true, data: { availability: 'no-cli', initialized: false } });
    } finally {
      await noCli.close();
    }

    const unindexed = await start({
      locate: fakeLocate,
      run: async () => ({ failed: true, stdout: '', stderr: 'No CodeGraph index found' }),
    });
    try {
      const status = await unindexed.call('/status', { directory });
      expect(status.status).toBe(200);
      expect(status.body).toEqual({
        ok: true,
        data: { availability: 'not-indexed', initialized: false, reason: 'No CodeGraph index found' },
      });
    } finally {
      await unindexed.close();
    }

    const broken = await start({
      locate: fakeLocate,
      run: async () => ({ failed: true, stdout: '', stderr: 'database is locked' }),
    });
    try {
      const status = await broken.call('/status', { directory });
      expect(status.status).toBe(502);
      expect(status.body.ok).toBe(false);
      expect(status.body.error.code).toBe('cli-failed');
    } finally {
      await broken.close();
    }
  });

  test('marks an initialized index as ready', async () => {
    const directory = await fixture();
    const service = await start({ locate: fakeLocate, run: fakeRun });
    try {
      const status = await service.call('/status', { directory });
      expect(status.body.data).toMatchObject({ availability: 'ready', initialized: true, nodeCount: 6 });
    } finally {
      await service.close();
    }
  });

  test('rejects bad input', async () => {
    const directory = await fixture();
    const service = await start({ locate: fakeLocate, run: fakeRun });
    try {
      expect((await service.call('/query', { directory, search: '' })).status).toBe(400);
      expect((await service.call('/status', { directory: 'relative/path' })).status).toBe(400);
      expect((await service.call('/nope', { directory })).status).toBe(404);
      expect((await service.call('/status', { directory: path.join(directory, 'missing') })).status).toBe(404);
      expect((await service.call('/status', { directory: path.join(directory, 'package.json') })).status).toBe(404);
      expect((await service.call('/node', { directory })).status).toBe(400);
      expect((await service.call('/implementations', { directory })).status).toBe(400);
      expect((await service.call('/files', { directory, tests: 'weird' })).status).toBe(400);
    } finally {
      await service.close();
    }
  });

  test('answers a symbol detail, cycles, implementations and test-filtered files', async () => {
    const directory = await fixture();
    const calls = [];
    const service = await start({
      locate: fakeLocate,
      run: async (command, args) => {
        calls.push(args);
        return fakeRun(command, args);
      },
    });
    try {
      const node = await service.call('/node', { directory, symbol: 'add' });
      expect(node.status).toBe(200);
      expect(node.body.data.node).toMatchObject({ name: 'add', filePath: 'src/math.ts' });
      expect(node.body.data.source).toContain('export const add');
      expect(node.body.data.callers).toHaveLength(1);

      const cycles = await service.call('/cycles', { directory });
      expect(cycles.status).toBe(200);
      expect(cycles.body.data.cycles).toEqual([['src/a.ts', 'src/b.ts']]);

      const implementations = await service.call('/implementations', { directory, symbol: 'Shape' });
      expect(implementations.status).toBe(200);
      expect(implementations.body.data.symbol).toBe('Shape');
      expect(implementations.body.data.implementations).toHaveLength(1);

      const only = await service.call('/files', { directory, tests: 'only' });
      expect(only.status).toBe(200);
      expect(only.body.data).toEqual([{ path: 'src/math.test.ts' }]);
      expect(calls.at(-1)).toContain('--tests');

      const excluded = await service.call('/files', { directory, tests: 'exclude' });
      expect(excluded.body.data).toHaveLength(2);
      expect(calls.at(-1)).toContain('--no-tests');

      const included = await service.call('/files', { directory, tests: 'include' });
      expect(included.body.data).toHaveLength(2);
      expect(calls.at(-1)).toContain('--tests');
      expect(calls.at(-1)).not.toContain('--no-tests');
    } finally {
      await service.close();
    }
  });

  test('gives impact the longer timeout while status and query stay short', async () => {
    const directory = await fixture();
    const timeouts = [];
    const service = await start({
      locate: fakeLocate,
      run: async (command, args, timeoutMs) => {
        timeouts.push({ command: args[0], timeoutMs });
        return fakeRun(command, args);
      },
    });
    try {
      await service.call('/status', { directory });
      await service.call('/query', { directory, search: 'add' });
      await service.call('/impact', { directory, symbol: 'add' });
      expect(timeouts.find((entry) => entry.command === 'status')?.timeoutMs).toBe(20_000);
      expect(timeouts.find((entry) => entry.command === 'query')?.timeoutMs).toBe(20_000);
      expect(timeouts.find((entry) => entry.command === 'impact')?.timeoutMs).toBe(60_000);
    } finally {
      await service.close();
    }
  });

  test('asks the node command for its report and runs it from the project', async () => {
    const directory = await fixture();
    const calls = [];
    const service = await start({
      locate: fakeLocate,
      run: async (command, args, _timeout, cwd) => {
        calls.push({ args, cwd });
        return fakeRun(command, args);
      },
    });
    try {
      const node = await service.call('/node', { directory, symbol: 'add', file: 'src/math.ts' });
      expect(node.status).toBe(200);
      const call = calls.find((entry) => entry.args[0] === 'node');
      expect(call.args).not.toContain('--json');
      expect(call.cwd).toBe(directory);
    } finally {
      await service.close();
    }
  });

  test('reports an unsupported Node runtime without running the CLI', async () => {
    const directory = await fixture();
    let runs = 0;
    const service = await start({
      locate: fakeLocate,
      run: async (command, args) => {
        runs += 1;
        return fakeRun(command, args);
      },
      nodeSupport: () => ({ supported: false, version: '26.0.0' }),
    });
    try {
      const status = await service.call('/status', { directory });
      expect(status.status).toBe(200);
      expect(status.body.data).toEqual({ availability: 'node-unsupported', initialized: false, reason: '26.0.0' });

      const query = await service.call('/query', { directory, search: 'add' });
      expect(query.status).toBe(503);
      expect(query.body.error.code).toBe('node-unsupported');
      expect(runs).toBe(0);
    } finally {
      await service.close();
    }
  });

  test('recognises the CLI Node guard without the server hint', async () => {
    const directory = await fixture();
    const service = await start({
      locate: fakeLocate,
      run: async () => ({ failed: true, stdout: '', stderr: '[CodeGraph] Unsupported Node.js version: 25.1.0' }),
    });
    try {
      const status = await service.call('/status', { directory });
      expect(status.body.data).toEqual({ availability: 'node-unsupported', initialized: false, reason: '' });

      const query = await service.call('/query', { directory, search: 'add' });
      expect(query.status).toBe(502);
      expect(query.body.error.code).toBe('node-unsupported');
    } finally {
      await service.close();
    }
  });

  test('marks a missing index on non-status routes with a stable code', async () => {
    const directory = await fixture();
    const service = await start({
      locate: fakeLocate,
      run: async () => ({ failed: true, stdout: '', stderr: 'No .codegraph/ index exists here' }),
    });
    try {
      const query = await service.call('/query', { directory, search: 'add' });
      expect(query.status).toBe(502);
      expect(query.body.error.code).toBe('not-indexed');
    } finally {
      await service.close();
    }
  });

  test('never answers without the bearer token', async () => {
    const directory = await fixture();
    const service = await start({ locate: fakeLocate, run: fakeRun });
    try {
      const anonymous = await fetch(`${service.base}/status?directory=${encodeURIComponent(directory)}`);
      expect(anonymous.status).toBe(401);
      const wrong = await fetch(`${service.base}/status?directory=${encodeURIComponent(directory)}`, { headers: { authorization: 'Bearer nope' } });
      expect(wrong.status).toBe(401);
    } finally {
      await service.close();
    }
  });
});

describe('runCodeGraph', () => {
  test('runs the CLI with telemetry disabled and survives a missing binary', async () => {
    const directory = await fixture();
    const answer = await runCodeGraph({ nodeBinary: 'node-does-not-exist-openchamber', cliPath: path.join(directory, 'cli.js') }, ['status', '--json', directory]);
    expect(answer.failed).toBe(true);
  });
});

describe('codegraph extension against the real CLI', () => {
  const cli = locateCodeGraph(process.platform, process.env, os.homedir(), (candidate) => fsSync.existsSync(candidate));
  test.skipIf(cli === null)('indexes a project and answers from the real index', async () => {
    const directory = await fixture();
    await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'codegraph-extension-fixture', version: '1.0.0' }));
    await fs.mkdir(path.join(directory, 'src'), { recursive: true });
    await fs.writeFile(path.join(directory, 'src', 'math.ts'), ['export const add = (a: number, b: number) => a + b;', 'export const use = () => add(1, 2);', ''].join('\n'));
    const init = await runCodeGraph(cli, ['init', directory, '--yes']);
    expect(init.failed).toBe(false);

    const service = await start({ locate: () => cli, run: runCodeGraph });
    try {
      const status = await service.call('/status', { directory });
      expect(status.body.data.initialized).toBe(true);
      expect(status.body.data.nodeCount).toBeGreaterThan(0);

      const hits = await service.call('/query', { directory, search: 'add' });
      expect(hits.body.data.some((hit) => hit.name === 'add')).toBe(true);

      const graph = await service.call('/graph', { directory, symbol: 'add' });
      expect(graph.body.data.callers.some((caller) => caller.name === 'use')).toBe(true);

      const node = await service.call('/node', { directory, symbol: 'add' });
      expect(node.status).toBe(200);
      expect(node.body.data.node).toMatchObject({ name: 'add', filePath: 'src/math.ts' });
      expect(node.body.data.source).toContain('export const add');
    } finally {
      await service.close();
    }
  }, 120_000);
});
