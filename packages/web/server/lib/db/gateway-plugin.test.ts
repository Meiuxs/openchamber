import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, expect, test, vi } from 'vitest';

import type { JsonObject } from '../shared/json-values.js';
import { materializeDbhubGatewayPlugin } from './gateway-plugin.js';

const dirs: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  delete process.env.OPENCHAMBER_AGENT_TOOL_URL;
  delete process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

interface PluginContext {
  tool: {
    transform: (callback: (registry: { add: (tool: CaptureTool) => void }) => Promise<void>) => Promise<void>;
  };
  permission: { assert: (input: JsonObject) => Promise<void> };
}

interface CaptureTool {
  name: string;
  execute: (input: JsonObject, context: CaptureContext) => Promise<JsonObject>;
}

interface CaptureContext {
  sessionID: string;
  agent: string;
  messageID: string;
  id: string;
  signal: AbortSignal;
}

interface PluginModule {
  setup: (ctx: PluginContext) => Promise<void>;
}

const loadPlugin = async (): Promise<PluginModule> => {
  const instanceDir = await mkdtemp(path.join(os.tmpdir(), 'oc-dbhub-plugin-url-'));
  dirs.push(instanceDir);
  const directory = await materializeDbhubGatewayPlugin({ instanceDir });
  const module: { default: PluginModule } = await import(`${pathToFileURL(path.join(directory, 'index.js')).href}?t=${Date.now()}`);
  return module.default;
};

const captureTools = async (plugin: PluginModule) => {
  const tools = new Map<string, CaptureTool>();
  await plugin.setup({
    tool: {
      transform: async (callback) => {
        await callback({ add: (tool) => { tools.set(tool.name, tool); } });
      },
    },
    permission: { assert: async () => undefined },
  });
  return tools;
};

test('the generated plugin forwards to the sibling dbhub tool and approval routes', async () => {
  process.env.OPENCHAMBER_AGENT_TOOL_URL = 'http://127.0.0.1:4100/api/openchamber/agent-tool';
  process.env.OPENCHAMBER_AGENT_TOOL_TOKEN = 'gateway-token';
  const urls: string[] = [];
  const responses = [
    { ok: true, data: { sources: [] } },
    { status: 'approval_required', approval: { action: 'dbhub_execute_sql', resources: ['write orders'] }, token: 'approval-token' },
    { ok: true, data: { statements: [] } },
  ];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    urls.push(String(input));
    const body = responses.shift() ?? { ok: true, data: {} };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  const plugin = await loadPlugin();
  const tools = await captureTools(plugin);
  const context = { sessionID: 'ses_1', agent: 'build', messageID: 'msg_1', id: 'call_1', signal: new AbortController().signal };

  const list = tools.get('dbhub_list_sources');
  expect(list).toBeDefined();
  await list?.execute({}, context);
  expect(urls[0]).toBe('http://127.0.0.1:4100/api/openchamber/dbhub/tool');

  const execute = tools.get('dbhub_execute_sql');
  expect(execute).toBeDefined();
  await execute?.execute({ sql: 'UPDATE orders SET status = 1' }, context);
  expect(urls[1]).toBe('http://127.0.0.1:4100/api/openchamber/dbhub/tool');
  expect(urls[2]).toBe('http://127.0.0.1:4100/api/openchamber/dbhub/approval');
});
