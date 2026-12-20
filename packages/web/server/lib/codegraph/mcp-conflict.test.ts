import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { hasUserCodeGraphMcp, projectDirectoriesFromSettings } from './mcp-conflict.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const tempDir = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codegraph-mcp-conflict-'));
  temporaryDirectories.push(directory);
  return directory;
};

type McpEntry = { type: string; command: string[] };
type TestConfig = { mcp: { servers?: Record<string, McpEntry>; codegraph?: McpEntry } };

const writeJson = async (filePath: string, value: TestConfig) => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value));
};

describe('hasUserCodeGraphMcp', () => {
  it('detects a user-configured codegraph MCP server in user config', async () => {
    const configDirectory = await tempDir();
    await writeJson(path.join(configDirectory, 'opencode.json'), {
      mcp: { servers: { codegraph: { type: 'local', command: ['codegraph', 'serve', '--mcp'] } } },
    });

    expect(hasUserCodeGraphMcp({ env: { OPENCODE_CONFIG_DIR: configDirectory }, homedir: await tempDir() })).toBe(true);
  });

  it('ignores other MCP entries and missing configs', async () => {
    const configDirectory = await tempDir();
    await writeJson(path.join(configDirectory, 'opencode.json'), {
      mcp: { servers: { other: { type: 'local', command: ['other'] } } },
    });

    expect(hasUserCodeGraphMcp({ env: { OPENCODE_CONFIG_DIR: configDirectory }, homedir: await tempDir() })).toBe(false);
    expect(hasUserCodeGraphMcp({ env: { OPENCODE_CONFIG_DIR: await tempDir() }, homedir: await tempDir() })).toBe(false);
  });

  it('detects a project-level codegraph MCP server', async () => {
    const project = await tempDir();
    const configDirectory = await tempDir();
    await writeJson(path.join(project, '.opencode', 'opencode.jsonc'), {
      mcp: { servers: { codegraph: { type: 'local', command: ['codegraph', 'serve', '--mcp'] } } },
    });

    expect(hasUserCodeGraphMcp({
      env: { OPENCODE_CONFIG_DIR: configDirectory },
      homedir: await tempDir(),
      projectDirectories: [project],
    })).toBe(true);
  });

  it('detects a custom OPENCODE_CONFIG file and legacy mcp keys', async () => {
    const custom = path.join(await tempDir(), 'custom-opencode.json');
    await writeJson(custom, { mcp: { codegraph: { type: 'local', command: ['codegraph'] } } });

    expect(hasUserCodeGraphMcp({
      env: { OPENCODE_CONFIG_DIR: await tempDir(), OPENCODE_CONFIG: custom },
      homedir: await tempDir(),
    })).toBe(true);
  });

  it('extracts configured project directories from settings', () => {
    expect(projectDirectoriesFromSettings({
      projects: [{ path: '/one' }, { path: '/two' }, { path: '' }],
    })).toEqual(['/one', '/two']);
    expect(projectDirectoriesFromSettings({ projects: ['/three', ''] })).toEqual(['/three']);
    expect(projectDirectoriesFromSettings(null)).toEqual([]);
  });
});
