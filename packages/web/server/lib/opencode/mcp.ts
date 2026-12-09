import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import {
  CONFIG_FILE,
  AGENT_SCOPE,
  readConfigFile,
  readConfigLayer,
  readConfigLayers,
  getJsonWriteTarget,
  getLayerError,
  getFolderConfigPaths,
  getProjectConfigCandidates,
  patchConfig,
} from './config-files.js';
import {
  toMcpEntity,
  readMcpEntries,
  readLayeredMcpEntries,
  writeMcpEntry,
  deleteMcpEntry,
} from './config-v2.js';
import { isString } from '../shared/object-guards.js';
import type { ConfigLayerError, OpenCodeConfigLayer } from './config-files.js';
import type { McpEntity } from './config-v2.js';

interface McpSource {
  path: string;
  config: OpenCodeConfigLayer;
  error: Pick<ConfigLayerError, 'code' | 'message'> | null;
  required: boolean;
}

function validateMcpName<Name>(name: Name): asserts name is Name & string {
  if (!name || !isString(name)) {
    throw new Error('MCP server name is required');
  }
  if (!/^[a-z0-9][a-z0-9_-]*[a-z0-9]$|^[a-z0-9]$/.test(name)) {
    throw new Error('MCP server name must be lowercase alphanumeric with hyphens/underscores');
  }
}

function readMcpSources(workingDirectory: string | null): McpSource[] {
  const layers = readConfigLayers(workingDirectory);
  const { userPath, userOverridePath, customPath } = layers.paths;
  const required = (filePath: string, config: OpenCodeConfigLayer) => ({ path: filePath, config, error: getLayerError(layers, filePath), required: true });
  const sources = [
    required(userPath, layers.userConfig),
    ...(userOverridePath ? [required(userOverridePath, layers.userOverrideConfig)] : []),
    ...(customPath ? [required(customPath, layers.customConfig)] : []),
    ...getFolderConfigPaths(workingDirectory).map((filePath) => ({ path: filePath, ...readConfigLayer(filePath), required: false })),
  ];
  const managedPath = managedConfigPath;
  return managedPath ? sources.filter((source) => !samePath(source.path, managedPath)) : sources;
}

function findMcpSource(sources: McpSource[], name: string) {
  for (const source of [...sources].reverse()) {
    if (source.error) {
      if (source.required) throwIfLayerError(source.error);
      continue;
    }
    const entry = readMcpEntries(source.config).get(name);
    if (entry) {
      return { ...source, section: entry.value, sectionKey: entry.key, legacy: entry.legacy };
    }
  }
  return null;
}

function throwIfLayerError(sourceError: Pick<ConfigLayerError, 'code' | 'message'>): never {
  throw Object.assign(new Error(sourceError.message), { code: sourceError.code });
}

let managedConfigPath: string | null = null;

const samePath = (left: string, right: string) => process.platform === 'win32'
  ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
  : path.resolve(left) === path.resolve(right);

export const setManagedMcpConfigPath = (filePath: string | null) => {
  managedConfigPath = filePath;
};

const managedConfigSchema = z.object({
  mcp: z.object({ servers: z.record(z.string(), z.unknown()) }).optional(),
});

type ManagedMcpConfigEntry = McpEntity & { name: string; scope: null; path: null; legacy: false; managed: true };

const readManagedMcpConfigs = (): ManagedMcpConfigEntry[] => {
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

const refuseManagedMcp = (name: string) => {
  if (readManagedMcpConfigs().some((entry) => entry.name === name)) {
    throw new Error(`MCP server "${name}" is managed by OpenChamber and cannot be changed from the settings page`);
  }
};

function toMcpConfigEntry(name: string, source: NonNullable<ReturnType<typeof findMcpSource>>, workingDirectory: string | null) {
  return {
    name,
    ...toMcpEntity(source.section),
    scope: !source.required && getProjectConfigCandidates(workingDirectory).includes(source.path)
      ? AGENT_SCOPE.PROJECT
      : AGENT_SCOPE.USER,
    sectionKey: source.sectionKey,
    legacy: source.legacy,
  };
}

function ensureProjectMcpConfigPath(workingDirectory: string) {
  const configDir = path.join(workingDirectory, '.opencode');
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
  }
  return path.join(configDir, 'opencode.json');
}

function listMcpConfigs(workingDirectory: string | null) {
  const sources = readMcpSources(workingDirectory);
  const names = readLayeredMcpEntries(sources.map((source) => source.config)).keys();
  const configs = Array.from(names, (name) => {
    const source = findMcpSource(sources, name);
    if (!source) throw new TypeError("Cannot read properties of null (reading 'section')");
    return toMcpConfigEntry(name, source, workingDirectory);
  });
  const managed = readManagedMcpConfigs();
  const managedNames = new Set(managed.map((entry) => entry.name));
  return [...managed, ...configs.filter((config) => !managedNames.has(config.name))];
}

function getMcpConfig(name: string, workingDirectory: string | null) {
  const managed = readManagedMcpConfigs().find((entry) => entry.name === name);
  if (managed) return managed;
  const source = findMcpSource(readMcpSources(workingDirectory), name);
  return source ? toMcpConfigEntry(name, source, workingDirectory) : null;
}

function createMcpConfig(name: string, mcpConfig: OpenCodeConfigLayer | null | undefined, workingDirectory: string | null, scope?: string) {
  validateMcpName(name);
  refuseManagedMcp(name);

  if (findMcpSource(readMcpSources(workingDirectory), name)) {
    throw new Error(`MCP server "${name}" already exists`);
  }
  const layers = readConfigLayers(workingDirectory);

  let targetPath = CONFIG_FILE;
  let config: OpenCodeConfigLayer = {};

  if (scope === AGENT_SCOPE.PROJECT) {
    if (!workingDirectory) {
      throw new Error('Project scope requires working directory');
    }
    targetPath = ensureProjectMcpConfigPath(workingDirectory);
    config = fs.existsSync(targetPath) ? readConfigFile(targetPath) : {};
  } else {
    const jsonTarget = getJsonWriteTarget(layers, AGENT_SCOPE.USER);
    targetPath = jsonTarget.path || CONFIG_FILE;
    config = jsonTarget.config || {};
  }

  const { name: _ignoredName, scope: _ignoredScope, ...entryData } = mcpConfig || {};
  writeMcpEntry(config, name, toMcpEntity(entryData));

  patchConfig(targetPath, () => ({ patch: { mcp: config.mcp }, result: undefined }), true);
  console.log(`Created MCP server config: ${name}`);
  return { path: targetPath };
}

function updateMcpConfig(name: string, updates: OpenCodeConfigLayer | null | undefined, workingDirectory: string | null) {
  refuseManagedMcp(name);
  const source = findMcpSource(readMcpSources(workingDirectory), name);

  if (!source) {
    throw new Error(`MCP server "${name}" not found`);
  }

  const existing = toMcpEntity(source.section);
  const { name: _ignoredName, scope: _ignoredScope, ...updateData } = updates || {};
  writeMcpEntry(source.config, name, toMcpEntity({ ...existing, ...updateData }));

  patchConfig(source.path, () => ({ patch: { mcp: source.config.mcp }, result: undefined }), true);
  console.log(`Updated MCP server config: ${name} (${source.path})`);
  return { path: source.path };
}

function deleteMcpConfig(name: string, workingDirectory: string | null) {
  refuseManagedMcp(name);
  const source = findMcpSource(readMcpSources(workingDirectory), name);

  if (!source || !deleteMcpEntry(source.config, name)) {
    throw new Error(`MCP server "${name}" not found`);
  }

  patchConfig(source.path, () => ({ patch: { mcp: source.config.mcp }, result: undefined }), true);
  console.log(`Deleted MCP server config: ${name} (${source.path})`);
  return { path: source.path };
}

export {
  listMcpConfigs,
  getMcpConfig,
  createMcpConfig,
  updateMcpConfig,
  deleteMcpConfig,
};
