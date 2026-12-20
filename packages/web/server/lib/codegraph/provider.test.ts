import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  codeGraphMcpServers,
  CODEGRAPH_CLI_RELATIVE,
  CODEGRAPH_GLOBAL_CLI_RELATIVE,
  findPackageRoot,
  globalInstallRoots,
  installRootOfCli,
  pathDerivedRoots,
  resolveCodeGraphRuntime,
  resolveHostNodeBinary,
} from './provider.js';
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
    }))).toEqual({
      nodeBinary: '/usr/bin/node',
      cliPath: '/custom/cli.js',
      source: 'override',
      installRoot: null,
    });
  });

  it('uses a bundled package when packaging provides one', () => {
    const bundled = path.join('/app', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      exists: (candidate) => candidate === bundled,
    }))).toMatchObject({ cliPath: bundled, source: 'bundled', installRoot: null });
  });

  it('prefers a managed install over a global one', async () => {
    const fsPromises = await import('node:fs/promises');
    const os = await import('node:os');
    const dataDirectory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'codegraph-provider-'));
    try {
      const managed = path.join(dataDirectory, 'tools', 'codegraph', 'versions', '1.6.7', CODEGRAPH_CLI_RELATIVE);
      const globalCli = path.join('/home/user', '.local', 'share', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
      await fsPromises.mkdir(path.dirname(managed), { recursive: true });
      await fsPromises.writeFile(managed, '');
      await fsPromises.writeFile(
        path.join(dataDirectory, 'tools', 'codegraph', 'current.json'),
        JSON.stringify({ version: '1.6.7', prefix: 'versions/1.6.7' }),
      );

      expect(resolveCodeGraphRuntime(runtimeLookup({
        dataDirectory,
        exists: (candidate) => candidate === managed || candidate === globalCli,
      }))).toEqual({
        nodeBinary: '/usr/bin/node',
        cliPath: managed,
        source: 'managed',
        installRoot: path.join(dataDirectory, 'tools', 'codegraph', 'versions', '1.6.7'),
      });
    } finally {
      await fsPromises.rm(dataDirectory, { recursive: true, force: true });
    }
  });

  it('finds the copy CodeGraph installed for the current user', () => {
    const installed = path.join('/home/user', '.local', 'share', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed, source: 'global', installRoot: path.join('/home/user', '.local', 'share', 'codegraph') });
  });

  it('finds the standalone installer bundle on POSIX', () => {
    const installed = path.join('/home/user', '.codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed, source: 'global', installRoot: path.join('/home/user', '.codegraph') });
  });

  it('honours CODEGRAPH_INSTALL_DIR for a relocated bundle', () => {
    const installed = path.join('/opt/codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'darwin',
      env: { CODEGRAPH_INSTALL_DIR: '/opt/codegraph' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed, source: 'global', installRoot: '/opt/codegraph' });
  });

  it('finds the Windows per-user install', () => {
    const installed = path.join('C:\\Users\\u\\AppData\\Local', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ nodeBinary: '/usr/bin/node', cliPath: installed, source: 'global' });
  });

  it('finds a machine-wide install under ProgramData', () => {
    const installed = path.join('C:\\ProgramData', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'win32',
      env: { ProgramData: 'C:\\ProgramData' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed, source: 'global' });
  });

  it('finds an admin npm global install under Program Files', () => {
    const installed = path.join('C:\\Program Files', 'nodejs', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed, source: 'global', installRoot: path.join('C:\\Program Files', 'nodejs') });
  });

  it('finds an npm global install under the roaming AppData prefix', () => {
    const installed = path.join('C:\\Users\\u\\AppData\\Roaming', 'npm', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'win32',
      env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed, source: 'global' });
  });

  it('finds a bun global install without executing the shim', () => {
    const installed = path.join('/home/user', '.bun', 'install', 'global', 'node_modules', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === installed,
    }))).toMatchObject({ cliPath: installed, source: 'global' });
  });

  it('finds a system-wide install on POSIX hosts', () => {
    const opt = path.join('/opt', 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === opt,
    }))).toMatchObject({ cliPath: opt, source: 'global' });
    const npmPrefix = path.join('/usr/local/lib', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === npmPrefix,
    }))).toMatchObject({ cliPath: npmPrefix, source: 'global' });
  });

  it('finds a distro npm prefix used by UOS/Kylin hosts', () => {
    const npmPrefix = path.join('/usr/lib', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === npmPrefix,
    }))).toMatchObject({ cliPath: npmPrefix, source: 'global' });
  });

  it('finds a user npm prefix created without sudo', () => {
    const npmGlobal = path.join('/home/user', '.npm-global', 'lib', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === npmGlobal,
    }))).toMatchObject({ cliPath: npmGlobal, source: 'global' });
    const localPrefix = path.join('/home/user', '.local', 'lib', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      platform: 'linux',
      exists: (candidate) => candidate === localPrefix,
    }))).toMatchObject({ cliPath: localPrefix, source: 'global' });
  });

  it('derives a CLI from PATH entries that resolve into the package', () => {
    const cli = path.join('/custom/lib', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    expect(resolveCodeGraphRuntime(runtimeLookup({
      env: { PATH: '/custom/bin' },
      pathEntries: ['/custom/bin'],
      realpath: (candidate) => {
        if (candidate === path.join('/custom/bin', 'codegraph')) return cli;
        throw new Error('missing');
      },
      exists: (candidate) => candidate === cli,
    }))).toMatchObject({ cliPath: cli, source: 'path', installRoot: path.dirname(path.join('/custom/lib', 'node_modules')) });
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
      path.join('C:\\Local', 'pnpm', 'global'),
      path.join('C:\\Users\\u', '.bun', 'install', 'global', 'node_modules'),
    ]);
  });

  it('drops roots whose environment value is missing or blank', () => {
    expect(globalInstallRoots({ platform: 'win32', env: { ProgramData: '   ' }, homedir: () => '' })).toEqual([]);
    expect(globalInstallRoots({ platform: 'linux', env: {}, homedir: () => '' })).toEqual(['/usr/local/lib', '/usr/lib', '/opt']);
  });

  it('adds the bun, pnpm, Volta and Homebrew roots on POSIX hosts', () => {
    expect(globalInstallRoots({ platform: 'darwin', env: {}, homedir: () => '/home/user' })).toEqual([
      path.join('/home/user', '.codegraph'),
      path.join('/home/user', '.local', 'share'),
      path.join('/home/user', '.local', 'lib'),
      path.join('/home/user', '.npm-global', 'lib'),
      '/usr/local/lib',
      '/usr/lib',
      '/opt',
      path.join('/home/user', '.bun', 'install', 'global', 'node_modules'),
      path.join('/home/user', '.local', 'share', 'pnpm', 'global'),
      path.join('/home/user', '.volta', 'tools', 'image', 'packages', '@colbymchenry', 'codegraph', 'lib', 'node_modules'),
      '/opt/homebrew/lib',
    ]);
  });

  it('checks CODEGRAPH_INSTALL_DIR before the platform defaults', () => {
    expect(globalInstallRoots({ platform: 'linux', env: { CODEGRAPH_INSTALL_DIR: '/srv/cg' }, homedir: () => '/home/user' })[0]).toBe('/srv/cg');
    expect(globalInstallRoots({ platform: 'win32', env: { CODEGRAPH_INSTALL_DIR: 'C:\\cg', LOCALAPPDATA: 'C:\\Local' }, homedir: () => '' })[0]).toBe('C:\\cg');
  });
});

describe('installRootOfCli', () => {
  it('derives the install prefix a staged or managed CLI lives in', () => {
    const prefix = path.join('/data', 'tools', 'codegraph', 'versions', '1.6.7');
    const cli = path.join(prefix, CODEGRAPH_CLI_RELATIVE);
    expect(installRootOfCli(cli)).toBe(prefix);
    expect(installRootOfCli(path.join('/opt', 'codegraph', 'dist', 'bin', 'codegraph.js'))).toBeNull();
  });
});

describe('pathDerivedRoots', () => {
  it('returns the package root a bin shim resolves into', () => {
    const real = path.join('/usr/local/lib', 'node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');
    expect(pathDerivedRoots(['/usr/local/bin'], (candidate) => {
      if (candidate === path.join('/usr/local/bin', 'codegraph')) return real;
      throw new Error('missing');
    })).toEqual([path.join('/usr/local/lib')]);
  });

  it('falls back to the prefix of a bin directory for a non-symlinked shim', () => {
    expect(pathDerivedRoots(['/usr/local/bin'], (candidate) => {
      if (candidate === path.join('/usr/local/bin', 'codegraph')) return candidate;
      throw new Error('missing');
    })).toEqual(['/usr/local', path.join('/usr/local', 'lib'), '/usr/local/bin']);
  });

  it('finds a custom npm prefix through a non-symlinked bin shim', () => {
    const cli = path.join('/custom/lib', CODEGRAPH_CLI_RELATIVE);
    expect(resolveCodeGraphRuntime(runtimeLookup({
      env: { PATH: '/custom/bin' },
      pathEntries: ['/custom/bin'],
      realpath: (candidate) => {
        if (candidate === path.join('/custom/bin', 'codegraph')) return candidate;
        throw new Error('missing');
      },
      exists: (candidate) => candidate === cli,
    }))).toMatchObject({ cliPath: cli, source: 'path' });
  });

  it('ignores PATH entries without a codegraph shim', () => {
    expect(pathDerivedRoots(['/bin', '/usr/bin'], () => {
      throw new Error('missing');
    })).toEqual([]);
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
  it('returns the entry with telemetry disabled and a bounded explore', () => {
    expect(codeGraphMcpServers({ enabled: true, runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' } })).toEqual({
      codegraph: {
        type: 'local',
        command: ['/n', '/p/cli.js', 'serve', '--mcp'],
        environment: {
          DO_NOT_TRACK: '1',
          CODEGRAPH_TELEMETRY: '0',
          CODEGRAPH_MCP_TOOLS: 'explore',
          CODEGRAPH_EXPLORE_MAX_CHARS: '8000',
        },
      },
    });
  });

  it('honours the explore budget override', () => {
    const servers = codeGraphMcpServers({
      enabled: true,
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      env: { OPENCHAMBER_CODEGRAPH_EXPLORE_MAX_CHARS: '12000' },
    });
    expect(servers.codegraph?.environment.CODEGRAPH_EXPLORE_MAX_CHARS).toBe('12000');
  });

  it('returns nothing when disabled or unavailable', () => {
    expect(codeGraphMcpServers({ enabled: false, runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' } })).toEqual({});
    expect(codeGraphMcpServers({ enabled: true, runtime: null })).toEqual({});
  });

  it('does not inject a doomed server when the Node runtime is unsupported', () => {
    expect(codeGraphMcpServers({
      enabled: true,
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      nodeSupported: false,
    })).toEqual({});
  });

  it('yields to a user-configured codegraph MCP server', () => {
    expect(codeGraphMcpServers({
      enabled: true,
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      userServerConfigured: true,
    })).toEqual({});
  });

  it('carries extra environment for Electron-hosted children', () => {
    const servers = codeGraphMcpServers({
      enabled: true,
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      extraEnvironment: { ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(servers.codegraph?.environment).toMatchObject({
      DO_NOT_TRACK: '1',
      CODEGRAPH_TELEMETRY: '0',
      CODEGRAPH_MCP_TOOLS: 'explore',
      ELECTRON_RUN_AS_NODE: '1',
    });
  });

  it('never lets extra environment turn telemetry or extra tools back on', () => {
    const servers = codeGraphMcpServers({
      enabled: true,
      runtime: { nodeBinary: '/n', cliPath: '/p/cli.js' },
      extraEnvironment: {
        DO_NOT_TRACK: '0',
        CODEGRAPH_TELEMETRY: '1',
        CODEGRAPH_MCP_TOOLS: 'explore,node',
      },
    });
    expect(servers.codegraph?.environment).toMatchObject({
      DO_NOT_TRACK: '1',
      CODEGRAPH_TELEMETRY: '0',
      CODEGRAPH_MCP_TOOLS: 'explore',
    });
  });
});
