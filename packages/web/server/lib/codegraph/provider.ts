import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import type { CodeGraphRuntimeSource } from './contracts.js';
import type { ManagedMcpServer } from '../opencode/managed-plugin-config.js';
import { readManagedInstall } from './managed.js';

export const CODEGRAPH_MCP_NAME = 'codegraph';

export const CODEGRAPH_CLI_RELATIVE = path.join('node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');

export const CODEGRAPH_GLOBAL_CLI_RELATIVE = path.join('current', 'lib', 'dist', 'bin', 'codegraph.js');

const CODEGRAPH_MODULE_CLI_RELATIVE = path.join('@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');

const DEFAULT_EXPLORE_MAX_CHARS = '8000';

export type CodeGraphRuntime = {
  nodeBinary: string;
  cliPath: string;
  source: CodeGraphRuntimeSource;
  installRoot: string | null;
};

export type CodeGraphMcpServers = Record<string, ManagedMcpServer>;

export type CodeGraphRuntimeLookup = {
  execPath: string;
  packageRoot: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homedir?: () => string;
  exists?: (candidate: string) => boolean;
  dataDirectory?: string;
  pathEntries?: string[];
  realpath?: (candidate: string) => string;
};

const defaultExists = (candidate: string) => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

const defaultRealpath = (candidate: string) => fs.realpathSync.native(candidate);

export const resolveHostNodeBinary = ({
  execPath,
  env = process.env,
  isBun = false,
}: {
  execPath: string;
  env?: NodeJS.ProcessEnv;
  isBun?: boolean;
}) => {
  if (!isBun) return execPath;
  return (env.OPENCHAMBER_NODE_BINARY ?? '').trim() || 'node';
};

const trimmed = (value: string | undefined) => (value ?? '').trim();

export const globalInstallRoots = ({ platform, env, homedir }: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv; homedir: () => string }): string[] => {
  const home = trimmed(homedir());
  const custom = trimmed(env.CODEGRAPH_INSTALL_DIR);
  if (platform === 'win32') {
    const appData = trimmed(env.APPDATA);
    const programFiles = trimmed(env.ProgramFiles);
    const localAppData = trimmed(env.LOCALAPPDATA);
    return [
      custom,
      localAppData,
      appData ? path.join(appData, 'npm') : '',
      trimmed(env.ProgramData),
      programFiles,
      programFiles ? path.join(programFiles, 'nodejs') : '',
      localAppData ? path.join(localAppData, 'pnpm', 'global') : '',
      home ? path.join(home, '.bun', 'install', 'global', 'node_modules') : '',
    ].filter(Boolean);
  }
  return [
    custom,
    home ? path.join(home, '.codegraph') : '',
    home ? path.join(home, '.local', 'share') : '',
    home ? path.join(home, '.local', 'lib') : '',
    home ? path.join(home, '.npm-global', 'lib') : '',
    '/usr/local/lib',
    '/usr/lib',
    '/opt',
    home ? path.join(home, '.bun', 'install', 'global', 'node_modules') : '',
    home ? path.join(home, '.local', 'share', 'pnpm', 'global') : '',
    home ? path.join(home, '.volta', 'tools', 'image', 'packages', '@colbymchenry', 'codegraph', 'lib', 'node_modules') : '',
    platform === 'darwin' && home ? '/opt/homebrew/lib' : '',
  ].filter(Boolean);
};

const expandPnpmRoots = (roots: string[]): string[] => roots.flatMap((root) => {
  if (path.basename(root) !== 'global' || path.basename(path.dirname(root)) !== 'pnpm') return [];
  try {
    return fs.readdirSync(root).map((entry) => path.join(root, entry, 'node_modules'));
  } catch {
    return [];
  }
});

const globalCliCandidates = (root: string): Array<{ cliPath: string; installRoot: string }> => [
  { cliPath: path.join(root, 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE), installRoot: path.join(root, 'codegraph') },
  { cliPath: path.join(root, CODEGRAPH_GLOBAL_CLI_RELATIVE), installRoot: root },
  { cliPath: path.join(root, CODEGRAPH_CLI_RELATIVE), installRoot: root },
  { cliPath: path.join(root, CODEGRAPH_MODULE_CLI_RELATIVE), installRoot: root },
];

export const pathDerivedRoots = (
  pathEntries: string[],
  realpath: (candidate: string) => string,
): string[] => {
  const roots: string[] = [];
  const add = (candidate: string) => {
    if (candidate && !roots.includes(candidate)) roots.push(candidate);
  };

  for (const entry of pathEntries) {
    for (const name of ['codegraph', 'codegraph.cmd', 'codegraph.exe']) {
      let resolved: string;
      try {
        resolved = realpath(path.join(entry, name));
      } catch {
        continue;
      }
      const marker = `${path.sep}@colbymchenry${path.sep}codegraph${path.sep}`;
      const index = resolved.indexOf(marker);
      if (index > 0) {
        const prefix = resolved.slice(0, index);
        add(path.basename(prefix) === 'node_modules' ? path.dirname(prefix) : prefix);
        continue;
      }
      if (path.basename(entry) === 'bin') {
        const prefix = path.dirname(entry);
        add(prefix);
        add(path.join(prefix, 'lib'));
      }
      add(entry);
    }
  }

  return roots;
};

export const installRootOfCli = (cliPath: string): string | null => {
  const marker = `${path.sep}node_modules${path.sep}`;
  const index = cliPath.indexOf(marker);
  return index > 0 ? cliPath.slice(0, index) : null;
};

export const resolveCodeGraphRuntime = ({
  execPath,
  packageRoot,
  env = process.env,
  platform = process.platform,
  homedir = () => '',
  exists = defaultExists,
  dataDirectory,
  pathEntries,
  realpath = defaultRealpath,
}: CodeGraphRuntimeLookup): CodeGraphRuntime | null => {
  const override = (env.OPENCHAMBER_CODEGRAPH_CLI ?? '').trim();
  if (override && exists(override)) return { nodeBinary: execPath, cliPath: override, source: 'override', installRoot: null };

  const bundled = path.join(packageRoot, CODEGRAPH_CLI_RELATIVE);
  if (exists(bundled)) return { nodeBinary: execPath, cliPath: bundled, source: 'bundled', installRoot: null };

  if (dataDirectory) {
    const managed = readManagedInstall(dataDirectory, exists);
    if (managed) return { nodeBinary: execPath, cliPath: managed.cliPath, source: 'managed', installRoot: managed.prefix };
  }

  const roots = globalInstallRoots({ platform, env, homedir });
  for (const root of [...roots, ...expandPnpmRoots(roots)]) {
    for (const { cliPath, installRoot } of globalCliCandidates(root)) {
      if (exists(cliPath)) return { nodeBinary: execPath, cliPath, source: 'global', installRoot };
    }
  }

  const entries = pathEntries ?? (env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const root of pathDerivedRoots(entries, realpath)) {
    for (const { cliPath } of globalCliCandidates(root)) {
      if (exists(cliPath)) return { nodeBinary: execPath, cliPath, source: 'path', installRoot: root };
    }
  }

  return null;
};

const packageJsonSchema = z.object({ name: z.string().optional() });

const readPackageName = (directory: string): string | undefined => {
  try {
    const parsed = packageJsonSchema.safeParse(JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')));
    return parsed.success ? parsed.data.name : undefined;
  } catch {
    return undefined;
  }
};

export const findPackageRoot = (startDirectory: string, packageName = '@openchamber/web'): string => {
  let current = path.resolve(startDirectory);
  for (;;) {
    if (readPackageName(current) === packageName) return current;
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(startDirectory);
    current = parent;
  }
};

export const codeGraphMcpServers = ({
  enabled,
  runtime,
  extraEnvironment,
  env = process.env,
  nodeSupported = true,
  userServerConfigured = false,
}: {
  enabled: boolean;
  runtime: Pick<CodeGraphRuntime, 'nodeBinary' | 'cliPath'> | null;
  extraEnvironment?: Record<string, string>;
  env?: NodeJS.ProcessEnv;
  nodeSupported?: boolean;
  userServerConfigured?: boolean;
}) => {
  if (!enabled || !runtime || !nodeSupported || userServerConfigured) return {};
  const requested = (extraEnvironment?.CODEGRAPH_EXPLORE_MAX_CHARS ?? env.OPENCHAMBER_CODEGRAPH_EXPLORE_MAX_CHARS ?? '').trim();
  const exploreMaxChars = /^\d+$/.test(requested) && Number.parseInt(requested, 10) > 0 ? requested : DEFAULT_EXPLORE_MAX_CHARS;
  return {
    [CODEGRAPH_MCP_NAME]: {
      type: 'local',
      command: [runtime.nodeBinary, runtime.cliPath, 'serve', '--mcp'],
      environment: {
        ...extraEnvironment,
        DO_NOT_TRACK: '1',
        CODEGRAPH_TELEMETRY: '0',
        CODEGRAPH_MCP_TOOLS: 'explore',
        CODEGRAPH_EXPLORE_MAX_CHARS: exploreMaxChars,
      },
    },
  } satisfies CodeGraphMcpServers;
};
