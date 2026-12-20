import fs from 'fs';
import path from 'path';
import { z } from 'zod';

import { toMcpEntity } from '../opencode/config-v2.js';
import { AGENT_SCOPE, getProjectConfigCandidates } from '../opencode/config-files.js';
import type { McpEntity } from '../opencode/config-v2.js';

let managedConfigPath: string | null = null;

const samePath = (left: string, right: string) => process.platform === 'win32'
  ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
  : path.resolve(left) === path.resolve(right);

export const setManagedMcpConfigPath = (filePath: string | null) => {
  managedConfigPath = filePath;
};

export const getManagedMcpConfigPath = () => managedConfigPath;

const managedConfigSchema = z.object({
  mcp: z.object({ servers: z.record(z.string(), z.unknown()) }).optional(),
});

type ManagedMcpConfigEntry = McpEntity & { name: string; scope: null; path: null; legacy: false; managed: true };

export const filterManagedMcpSources = <Source extends { path: string }>(sources: Source[]): Source[] => {
  const managedPath = managedConfigPath;
  return managedPath ? sources.filter((source) => !samePath(source.path, managedPath)) : sources;
};

export const readManagedMcpConfigs = (): ManagedMcpConfigEntry[] => {
  if (!managedConfigPath) return [];
  let text: string;
  try {
    text = fs.readFileSync(managedConfigPath, 'utf8');
  } catch {
    return [];
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return [];
  }
  const parsed = managedConfigSchema.safeParse(parsedJson);
  if (!parsed.success) return [];
  return Object.entries(parsed.data.mcp?.servers ?? {}).map(([name, raw]) => ({
    name,
    ...toMcpEntity(raw),
    scope: null,
    path: null,
    legacy: false,
    managed: true,
  }));
};

export const refuseManagedMcp = (name: string) => {
  if (readManagedMcpConfigs().some((entry) => entry.name === name)) {
    throw new Error(`MCP server "${name}" is managed by OpenChamber and cannot be changed from the settings page`);
  }
};

export const mergeManagedMcpConfigs = <Config extends { name: string }>(configs: Config[]): Array<Config | ManagedMcpConfigEntry> => {
  const managed = readManagedMcpConfigs();
  const managedNames = new Set(managed.map((entry) => entry.name));
  return [...managed, ...configs.filter((config) => !managedNames.has(config.name))];
};

export const findManagedMcpConfig = (name: string): ManagedMcpConfigEntry | undefined =>
  readManagedMcpConfigs().find((entry) => entry.name === name);

export const resolveMcpSourceScope = (source: { required: boolean; path: string }, workingDirectory: string | null) =>
  (!source.required && getProjectConfigCandidates(workingDirectory).includes(source.path)
    ? AGENT_SCOPE.PROJECT
    : AGENT_SCOPE.USER);
