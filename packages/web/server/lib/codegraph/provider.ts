import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import type { ManagedMcpServer } from '../opencode/managed-plugin-config.js';

export const CODEGRAPH_MCP_NAME = 'codegraph';

export const CODEGRAPH_CLI_RELATIVE = path.join('node_modules', '@colbymchenry', 'codegraph', 'dist', 'bin', 'codegraph.js');

export const CODEGRAPH_GLOBAL_CLI_RELATIVE = path.join('current', 'lib', 'dist', 'bin', 'codegraph.js');

export type CodeGraphRuntime = {
  nodeBinary: string;
  cliPath: string;
};

export type CodeGraphMcpServers = Record<string, ManagedMcpServer>;

export type CodeGraphRuntimeLookup = {
  execPath: string;
  packageRoot: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homedir?: () => string;
  exists?: (candidate: string) => boolean;
};

const defaultExists = (candidate: string) => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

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
  if (platform === 'win32') {
    const appData = trimmed(env.APPDATA);
    const programFiles = trimmed(env.ProgramFiles);
    return [
      trimmed(env.LOCALAPPDATA),
      appData ? path.join(appData, 'npm') : '',
      trimmed(env.ProgramData),
      programFiles,
      programFiles ? path.join(programFiles, 'nodejs') : '',
    ].filter(Boolean);
  }
  const home = trimmed(homedir());
  return [home ? path.join(home, '.local', 'share') : '', '/usr/local/lib', '/opt'].filter(Boolean);
};

const globalCliCandidates = (root: string) => [
  path.join(root, 'codegraph', CODEGRAPH_GLOBAL_CLI_RELATIVE),
  path.join(root, CODEGRAPH_CLI_RELATIVE),
];

export const resolveCodeGraphRuntime = ({
  execPath,
  packageRoot,
  env = process.env,
  platform = process.platform,
  homedir = () => '',
  exists = defaultExists,
}: CodeGraphRuntimeLookup): CodeGraphRuntime | null => {
  const override = (env.OPENCHAMBER_CODEGRAPH_CLI ?? '').trim();
  if (override && exists(override)) return { nodeBinary: execPath, cliPath: override };

  const bundled = path.join(packageRoot, CODEGRAPH_CLI_RELATIVE);
  if (exists(bundled)) return { nodeBinary: execPath, cliPath: bundled };

  for (const root of globalInstallRoots({ platform, env, homedir })) {
    for (const candidate of globalCliCandidates(root)) {
      if (exists(candidate)) return { nodeBinary: execPath, cliPath: candidate };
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
}: {
  enabled: boolean;
  runtime: CodeGraphRuntime | null;
  extraEnvironment?: Record<string, string>;
}) => {
  if (!enabled || !runtime) return {};
  return {
    [CODEGRAPH_MCP_NAME]: {
      type: 'local',
      command: [runtime.nodeBinary, runtime.cliPath, 'serve', '--mcp'],
      environment: { DO_NOT_TRACK: '1', CODEGRAPH_MCP_TOOLS: 'explore', ...extraEnvironment },
    },
  } satisfies CodeGraphMcpServers;
};
