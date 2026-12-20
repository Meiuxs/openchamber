import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

import { getManagedMcpConfigPath } from '../fork/managed-mcp.js';
import { readConfigLayer } from '../opencode/config-files.js';
import { readMcpEntries } from '../opencode/config-v2.js';
import { CODEGRAPH_MCP_NAME } from './provider.js';

export type UserCodeGraphMcpOptions = {
  env?: NodeJS.ProcessEnv;
  homedir?: string;
  projectDirectories?: readonly string[];
};

const samePath = (left: string, right: string) => (
  process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right)
);

const settingsSchema = z.object({
  projects: z.union([
    z.array(z.string()).transform((paths) => paths.map((value) => ({ path: value }))),
    z.array(z.object({ path: z.string() }).passthrough()),
  ]).optional(),
}).passthrough();

export type UserMcpSettings = {
  projects?: unknown;
};

const isFile = (target: string) => {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
};

export const userConfigDirectory = ({
  env = process.env,
  homedir = os.homedir(),
}: Pick<UserCodeGraphMcpOptions, 'env' | 'homedir'> = {}) => {
  const explicit = (env.OPENCODE_CONFIG_DIR ?? '').trim();
  if (explicit) return path.resolve(explicit);
  const xdg = (env.XDG_CONFIG_HOME ?? '').trim();
  return path.join(xdg ? path.resolve(xdg) : path.join(homedir, '.config'), 'opencode');
};

export const userMcpConfigCandidates = ({
  env = process.env,
  homedir = os.homedir(),
  projectDirectories = [],
}: UserCodeGraphMcpOptions = {}): string[] => {
  const configDirectory = userConfigDirectory({ env, homedir });
  const candidates = [
    path.join(configDirectory, 'opencode.json'),
    path.join(configDirectory, 'opencode.jsonc'),
  ];
  const custom = (env.OPENCODE_CONFIG ?? '').trim();
  if (custom) candidates.push(path.resolve(custom));
  for (const project of projectDirectories) {
    if (!project) continue;
    candidates.push(
      path.join(project, '.opencode', 'opencode.json'),
      path.join(project, '.opencode', 'opencode.jsonc'),
      path.join(project, 'opencode.json'),
      path.join(project, 'opencode.jsonc'),
    );
  }
  const managedPath = getManagedMcpConfigPath();
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    if (!isFile(candidate)) return false;
    if (managedPath && samePath(candidate, managedPath)) return false;
    const key = process.platform === 'win32' ? path.resolve(candidate).toLowerCase() : path.resolve(candidate);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const hasUserCodeGraphMcp = (options: UserCodeGraphMcpOptions = {}): boolean => {
  for (const candidate of userMcpConfigCandidates(options)) {
    try {
      const { config } = readConfigLayer(candidate);
      if (config && readMcpEntries(config).has(CODEGRAPH_MCP_NAME)) return true;
    } catch {
      continue;
    }
  }
  return false;
};

export const projectDirectoriesFromSettings = (settings: UserMcpSettings | null | undefined): string[] => {
  const parsed = settingsSchema.safeParse(settings);
  if (!parsed.success || !parsed.data.projects) return [];
  return parsed.data.projects
    .map((entry) => entry.path.trim())
    .filter(Boolean);
};
