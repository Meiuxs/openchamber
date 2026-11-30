import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createManagedConfigRuntime, MANAGED_CONFIG_FILE_NAME } from './managed-config-file.js';

const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const createHarness = async ({ env = {}, listManagedMcpServers } = {}) => {
  const instanceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-managed-mcp-'));
  temporaryDirectories.push(instanceDir);
  const runtime = createManagedConfigRuntime({
    fsPromises: fs,
    path,
    instanceDir,
    env,
    readSettings: () => ({}),
    listManagedMcpServers,
  });
  return { runtime, instanceDir };
};

const codegraphServer = {
  codegraph: {
    type: 'local',
    command: ['/usr/bin/node', '/pkg/codegraph.js', 'serve', '--mcp'],
    environment: { DO_NOT_TRACK: '1' },
  },
};

const readManagedFile = async (instanceDir) => JSON.parse(await fs.readFile(path.join(instanceDir, MANAGED_CONFIG_FILE_NAME), 'utf8'));

describe('managed config mcp section', () => {
  it('writes mcp.servers into the managed config file it owns', async () => {
    const { runtime, instanceDir } = await createHarness({ listManagedMcpServers: async () => codegraphServer });
    await runtime.buildManagedChildEnv();
    expect((await readManagedFile(instanceDir)).mcp.servers.codegraph).toEqual(codegraphServer.codegraph);
  });

  it('omits the mcp key when no managed servers are configured', async () => {
    const { runtime, instanceDir } = await createHarness();
    await runtime.buildManagedChildEnv();
    expect((await readManagedFile(instanceDir)).mcp).toBeUndefined();
  });

  it('injects mcp.servers into OPENCODE_CONFIG_CONTENT when the user owns the config', async () => {
    const { runtime } = await createHarness({
      env: { OPENCODE_CONFIG: '/custom/opencode.json' },
      listManagedMcpServers: async () => codegraphServer,
    });
    const childEnv = await runtime.buildManagedChildEnv();
    const content = JSON.parse(childEnv.OPENCODE_CONFIG_CONTENT ?? '{}');
    expect(content.mcp.servers.codegraph).toEqual(codegraphServer.codegraph);
  });

  it('survives a failing mcp provider instead of blocking the OpenCode child env', async () => {
    const { runtime, instanceDir } = await createHarness({
      listManagedMcpServers: async () => { throw new Error('boom'); },
    });
    await expect(runtime.buildManagedChildEnv()).resolves.toMatchObject({ OPENCODE_CONFIG: path.join(instanceDir, MANAGED_CONFIG_FILE_NAME) });
    expect((await readManagedFile(instanceDir)).mcp).toBeUndefined();
  });
});
