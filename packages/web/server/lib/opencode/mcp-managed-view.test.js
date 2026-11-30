import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { registerConfigEntityRoutes } from './config-entity-routes.js';
import { createMcpConfig, deleteMcpConfig, getMcpConfig, listMcpConfigs, setManagedMcpConfigPath, updateMcpConfig } from './mcp.js';

const temporaryDirectories = [];

afterEach(async () => {
  setManagedMcpConfigPath(null);
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const MANAGED_SERVER = {
  'managed-fixture-server': {
    type: 'local',
    command: ['/usr/bin/node', '/pkg/codegraph.js', 'serve', '--mcp'],
    environment: { DO_NOT_TRACK: '1' },
  },
};

const pointAtManagedFile = async (content = JSON.stringify({ mcp: { servers: MANAGED_SERVER } })) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-managed-mcp-view-'));
  temporaryDirectories.push(directory);
  const filePath = path.join(directory, 'opencode.managed.json');
  await fs.writeFile(filePath, content);
  setManagedMcpConfigPath(filePath);
  return filePath;
};

describe('managed MCP servers in the settings view', () => {
  it('lists the managed server as a read-only entry', async () => {
    await pointAtManagedFile();
    const entry = listMcpConfigs(null).find((candidate) => candidate.name === 'managed-fixture-server');
    expect(entry).toMatchObject({
      name: 'managed-fixture-server',
      type: 'local',
      command: MANAGED_SERVER['managed-fixture-server'].command,
      environment: { DO_NOT_TRACK: '1' },
      managed: true,
      scope: null,
      path: null,
    });
    expect(getMcpConfig('managed-fixture-server', null)).toEqual(entry);
  });

  it('keeps the managed server read-only when OpenChamber hands that same file to OpenCode', async () => {
    const filePath = await pointAtManagedFile();
    const previousConfig = process.env.OPENCODE_CONFIG;
    process.env.OPENCODE_CONFIG = filePath;
    try {
      const entry = listMcpConfigs(null).find((candidate) => candidate.name === 'managed-fixture-server');
      expect(entry).toMatchObject({ name: 'managed-fixture-server', managed: true, path: null, scope: null });
      expect(getMcpConfig('managed-fixture-server', null)).toEqual(entry);
    } finally {
      if (previousConfig === undefined) delete process.env.OPENCODE_CONFIG;
      else process.env.OPENCODE_CONFIG = previousConfig;
    }
  });

  it('shows the managed entry over a same-named server the user configured', async () => {
    const managedPath = await pointAtManagedFile();
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-managed-mcp-view-'));
    temporaryDirectories.push(directory);
    const userPath = path.join(directory, 'opencode.json');
    await fs.writeFile(userPath, JSON.stringify({ mcp: { servers: { 'managed-fixture-server': { type: 'local', command: ['user-owned'] } } } }));
    const previousConfig = process.env.OPENCODE_CONFIG;
    process.env.OPENCODE_CONFIG = userPath;
    try {
      const entry = listMcpConfigs(null).find((candidate) => candidate.name === 'managed-fixture-server');
      expect(entry).toMatchObject({ managed: true, command: MANAGED_SERVER['managed-fixture-server'].command });
      expect(entry).not.toMatchObject({ path: userPath });
      expect(getMcpConfig('managed-fixture-server', null)).toEqual(entry);
    } finally {
      if (previousConfig === undefined) delete process.env.OPENCODE_CONFIG;
      else process.env.OPENCODE_CONFIG = previousConfig;
    }
    expect(managedPath).not.toBe(userPath);
  });

  it('refuses every mutation of a managed server', async () => {
    await pointAtManagedFile();
    expect(() => createMcpConfig('managed-fixture-server', null, null)).toThrow('is managed by OpenChamber');
    expect(() => updateMcpConfig('managed-fixture-server', { disabled: true }, null)).toThrow('is managed by OpenChamber');
    expect(() => deleteMcpConfig('managed-fixture-server', null)).toThrow('is managed by OpenChamber');
  });

  it('shows nothing when the managed file is missing or unreadable', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-managed-mcp-view-'));
    temporaryDirectories.push(directory);
    setManagedMcpConfigPath(path.join(directory, 'opencode.managed.json'));
    expect(getMcpConfig('managed-fixture-server', null)).toBeNull();

    await fs.writeFile(path.join(directory, 'opencode.managed.json'), 'not json');
    expect(getMcpConfig('managed-fixture-server', null)).toBeNull();

    await fs.writeFile(path.join(directory, 'opencode.managed.json'), JSON.stringify({ mcp: { servers: { 'managed-fixture-server': 'wrong' } } }));
    expect(getMcpConfig('managed-fixture-server', null)).toMatchObject({ name: 'managed-fixture-server', managed: true });
  });

  it('serves the managed entry over the HTTP API and refuses edits', async () => {
    await pointAtManagedFile();
    const app = express();
    app.use(express.json());
    registerConfigEntityRoutes(app, {
      resolveProjectDirectory: async () => ({ directory: null }),
      resolveOptionalProjectDirectory: async () => ({ directory: null }),
      listMcpConfigs,
      getMcpConfig,
      createMcpConfig,
      updateMcpConfig,
      deleteMcpConfig,
    });

    const list = await request(app).get('/api/config/mcp');
    expect(list.status).toBe(200);
    expect(list.body.find((entry) => entry.name === 'managed-fixture-server')).toMatchObject({
      managed: true,
      type: 'local',
      command: MANAGED_SERVER['managed-fixture-server'].command,
    });

    const patched = await request(app).patch('/api/config/mcp/managed-fixture-server').send({ disabled: true });
    expect(patched.status).toBe(409);
    expect((await request(app).delete('/api/config/mcp/managed-fixture-server')).status).toBe(409);
  });

  it('shows no managed entry before the server points at its instance file', () => {
    expect(listMcpConfigs(null).some((candidate) => candidate.name === 'managed-fixture-server' && candidate.managed === true)).toBe(false);
  });
});
