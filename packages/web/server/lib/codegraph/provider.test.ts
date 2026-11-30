import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { codeGraphMcpServers, CODEGRAPH_CLI_RELATIVE, CODEGRAPH_GLOBAL_CLI_RELATIVE, findPackageRoot, resolveCodeGraphRuntime, resolveHostNodeBinary, globalInstallRoots } from './provider.js';
import type { CodeGraphRuntimeLookup } from './provider.js';

const runtimeLookup = (overrides: Partial<CodeGraphRuntimeLookup> = {}): CodeGraphRuntimeLookup => ({
  execPath: '/usr/bin/node',
  packageRoot: '/app',
  env: {},
  platform: 'linux',
  homedir: () => '/home/user',
  exists: () => false,
  ...overrides,
});

describe('resolveCodeGraphRuntime', () => {
  it('prefers an explicit env override', () => {
    expect(resolveCodeGraphRuntime(runtimeLookup({
      env: { OPENCHAMBER_CODEGRAPH_CLI: '/custom/cli.js' },
      exists: (candidate) => candidate === '/custom/cli.js',
    }))).toEqual({ nodeBinary: '/usr/bin/node', cliPath: '/custom/cli.js' });
  });

  it('uses a bundled package when packaging provides one', () => {
    const bundled = path.join('/app', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      exists: (candidate) => candidate === bundled,
    }))).toEqual({ nodeBinary: '/usr/bin/node', cliPath: bundled });
  });

  it('finds the copy CodeGraph installed for the current user', () => {
    const installed = path.join('/home/user', '.local', 'share', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed });
  });

  it('finds the Windows per-user install', () => {
    const installed = path.join('C:\\Users\\u\\AppData\\Local', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ nodeBinary: '/usr/bin/node', cliPath: installed });
  });

  it('finds a machine-wide install under ProgramData', () => {
    const installed = path.join('C:\\ProgramData', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'win32',
      env: { ProgramData: 'C:\\ProgramData' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed });
  });

  it('finds an admin npm global install under Program Files', () => {
    const installed = path.join('C:\\Program Files', 'nodejs', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed });
  });

  it('finds an npm global install under the roaming AppData prefix', () => {
    const installed = path.join('C:\\Users\\u\\AppData\\Roaming', 'npm', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'win32',
      env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed });
  });

  it('finds a system-wide install on POSIX hosts', () => {
    const opt = path.join('/opt', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === opt,
    }))).toMatchObject({ cliPath: opt });
    const npmPrefix = path.join('/usr/local/lib', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === npmPrefix,
    }))).toMatchObject({ cliPath: npmPrefix });
  });

  it('never probes a relative root when the home directory is unknown', () => {
    const probed: string[] = [];
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      homedir: () => '',
      exists: (candidate) => {
        probed.push(candidate);
        return false;
      },
    }))).toBeNull();
    expect(probed.every((candidate) => path.isAbsolute(candidate))).toBe(true);
  });

  it('returns null when the CLI is nowhere to be found', () => {
    expect(resolveCodeGraphRuntime(runtimeLookup())).toBeNull();
  });
});

describe('globalInstallRoots', () => {
  it('checks user-scoped locations before machine-wide ones', () => {
    expect(globalInstallRoots({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Local', APPDATA: 'C:\\Roaming', ProgramData: 'C:\\ProgramData', ProgramFiles: 'C:\\Program Files' },
      homedir: () => 'C:\\Users\\u',
    })).toEqual([
      'C:\\Local',
      path.join('C:\\Roaming', 'npm'),
      'C:\\ProgramData',
      'C:\\Program Files',
      path.join('C:\\Program Files', 'nodejs'),
    ]);
  });

  it('drops roots whose environment value is missing or blank', () => {
    expect(globalInstallRoots({ platform: 'win32', env: { ProgramData: '   ' }, homedir: () => '' })).toEqual([]);
    expect(globalInstallRoots({ platform: 'linux', env: {}, homedir: () => '' })).toEqual(['/usr/local/lib', '/opt']);
  });
});

describe('findPackageRoot', () => {
  it('walks up to the package that declares the name', async () => {
    const fsPromises = await import('node:fs/promises');
    const os = await import('node:os');
    const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'codegraph-root-'));
    try {
      await fsPromises.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: '@openchamber/web' }));
      await fsPromises.mkdir(path.join(root, 'build', 'server'), { recursive: true });
      expect(findPackageRoot(path.join(root, 'build', 'server'))).toBe(root);
    } finally {
      await fsPromises.rm(root, { recursive: true, force: true });
    }
  });
});

describe('resolveHostNodeBinary', () => {
  it('uses the host executable directly under real Node', () => {
    expect(resolveHostNodeBinary({ execPath: '/usr/bin/node', isBun: false })).toBe('/usr/bin/node');
  });

  it('never hands bun to CodeGraph, which blocks any Node major above 24', () => {
    expect(resolveHostNodeBinary({ execPath: '/home/user/.bun/bin/bun', isBun: true, env: {} })).toBe('node');
  });

  it('honours an explicit node override when the host is bun', () => {
    expect(resolveHostNodeBinary({
      execPath: '/home/user/.bun/bin/bun',
      isBun: true,
      env: { OPENCHAMBER_NODE_BINARY: ' /opt/node22/bin/node ' },
    })).toBe('/opt/node22/bin/node');
  });
});

describe('codeGraphMcpServers', () => {
  it('returns the entry with telemetry disabled', () => {
    expect(codeGraphMcpServers({ enabled: true, runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' } })).toEqual({
      codegraph: {
        type: 'local',
        command: ['/n', '/p/cli.js', 'serve', '--mcp'],
        environment: { DO_NOT_TRACK: '1', CODEGRAPH_MCP_TOOLS: 'explore' },
      },
    });
  });

  it('returns nothing when disabled or unavailable', () => {
    expect(codeGraphMcpServers({ enabled: false, runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' } })).toEqual({});
    expect(codeGraphMcpServers({ enabled: true, runtime: null })).toEqual({});
  });

  it('carries extra environment for Electron-hosted children', () => {
    const servers = codeGraphMcpServers({
      enabled: true,
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      extraEnvironment: { ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(servers.codegraph?.environment).toEqual({
      DO_NOT_TRACK: '1',
      CODEGRAPH_MCP_TOOLS: 'explore',
      ELECTRON_RUN_AS_NODE: '1',
    });
  });
});
