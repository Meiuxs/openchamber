import fs from 'node:fs/promises';
import path from 'node:path';

export const DBHUB_GATEWAY_PLUGIN_ID = 'openchamber-dbhub-gateway';

const PLUGIN_PACKAGE_JSON = `${JSON.stringify({
  name: DBHUB_GATEWAY_PLUGIN_ID,
  version: '0.0.0',
  private: true,
  type: 'module',
  exports: { '.': './index.js' },
}, null, 2)}\n`;

const TOOL_DESCRIPTIONS = {
  list: 'List database bindings available in the current project with their source handles, engine, host:port/database, read-only or read/write mode, SSH and health metadata. Never includes credentials.',
  execute: 'Run SQL against a configured database binding. Omit source to use the current session binding. Read-only bindings refuse writes natively; writes on read/write bindings require user approval. Supports maxRows override and optional csv/json export.',
  search: 'Search database objects (tables, views, columns, indexes) on a configured database binding. Omit source to use the current session binding. Always read-only.',
};

const PLUGIN_SOURCE = `const readConnection = () => {
  const base = process.env.OPENCHAMBER_AGENT_TOOL_URL
  const token = process.env.OPENCHAMBER_AGENT_TOOL_TOKEN
  if (!base || !token || !URL.canParse(base)) return null
  const toolUrl = new URL('../dbhub/tool', base).href
  const approvalUrl = new URL('../dbhub/approval', base).href
  return { toolUrl, approvalUrl, token }
}

const failure = (payload) => ({
  content: JSON.stringify(payload),
  metadata: { openchamber: { dbhub: true, ok: false } },
})

const success = (payload) => ({
  content: JSON.stringify(payload),
  metadata: { openchamber: { dbhub: true, ok: true } },
})

const postJson = async (url, token, body, signal) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  const text = (await response.text()).trim()
  let parsed = null
  try { parsed = text ? JSON.parse(text) : null } catch {}
  return { status: response.status, parsed, text }
}

const normalizeResult = (result) => {
  if (!result || typeof result !== 'object') return failure({ ok: false, code: 'invalid_response', message: 'OpenChamber returned an invalid response' })
  if (result.ok === true) return success(result.data ?? { ok: true })
  return failure({ ok: false, code: result.code || 'gateway_error', message: result.message || 'The database operation failed' })
}

const runTool = async (ctx, tool, input, context) => {
  const connection = readConnection()
  if (!connection) return failure({ ok: false, code: 'gateway_unavailable', message: 'OpenChamber database gateway connection is unavailable' })
  const body = {
    tool,
    args: input && typeof input === 'object' ? input : {},
    sessionID: context.sessionID,
    messageID: context.messageID,
    callID: context.id,
  }
  let result = await postJson(connection.toolUrl, connection.token, body, context.signal)
  if (!result.parsed || typeof result.parsed !== 'object') {
    return result.status === 401
      ? failure({ ok: false, code: 'unauthorized', message: 'OpenChamber did not accept the gateway credentials; restarting OpenChamber usually fixes it' })
      : failure({ ok: false, code: 'invalid_response', message: 'The database gateway returned an invalid response' })
  }
  if (result.parsed.status === 'approval_required') {
    const approval = result.parsed.approval
    const approvalToken = result.parsed.token
    if (!approval || typeof approval.action !== 'string' || !Array.isArray(approval.resources) || typeof approvalToken !== 'string') {
      return failure({ ok: false, code: 'invalid_response', message: 'The database gateway requested an invalid approval' })
    }
    let approved = false
    let reason = 'denied'
    if (typeof ctx.permission?.assert !== 'function') {
      reason = 'unavailable'
    } else {
      try {
        await ctx.permission.assert({
          sessionID: context.sessionID,
          agent: context.agent,
          action: approval.action,
          resources: approval.resources.filter((entry) => typeof entry === 'string'),
          source: { type: 'tool', messageID: context.messageID, id: context.id },
        })
        approved = true
      } catch {
        approved = false
      }
    }
    result = await postJson(connection.approvalUrl, connection.token, { token: approvalToken, approved, reason }, context.signal)
    if (!result.parsed || typeof result.parsed !== 'object') {
      return failure({ ok: false, code: 'invalid_response', message: 'The database gateway returned an invalid approval response' })
    }
  }
  return normalizeResult(result.parsed)
}

export default {
  id: ${JSON.stringify(DBHUB_GATEWAY_PLUGIN_ID)},
  setup: async (ctx) => {
    await ctx.tool.transform((tools) => {
      tools.add({
        name: 'dbhub_list_sources',
        description: ${JSON.stringify(TOOL_DESCRIPTIONS.list)},
        options: { codemode: false },
        input: { type: 'object', properties: {}, additionalProperties: false },
        async execute(input, context) {
          return runTool(ctx, 'dbhub_list_sources', input, context)
        },
      })
      tools.add({
        name: 'dbhub_execute_sql',
        description: ${JSON.stringify(TOOL_DESCRIPTIONS.execute)},
        options: { codemode: false },
        input: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Source handle or alias; omit for the current session binding' },
            sql: { type: 'string', description: 'SQL to execute; multiple statements may be separated by semicolons' },
            maxRows: { type: 'integer', minimum: 0, description: 'Row cap for this call; 0 means unlimited, omit for the default' },
            export: { type: 'string', enum: ['csv', 'json'], description: 'Write results to a host file and return a summary' },
          },
          required: ['sql'],
          additionalProperties: false,
        },
        async execute(input, context) {
          return runTool(ctx, 'dbhub_execute_sql', input, context)
        },
      })
      tools.add({
        name: 'dbhub_search_objects',
        description: ${JSON.stringify(TOOL_DESCRIPTIONS.search)},
        options: { codemode: false },
        input: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Source handle or alias; omit for the current session binding' },
            object_type: { type: 'string', description: 'Object type to search' },
            pattern: { type: 'string', description: 'LIKE pattern' },
            schema: { type: 'string', description: 'Filter to schema' },
            table: { type: 'string', description: 'Filter to table' },
            detail_level: { type: 'string', description: 'names, summary or full' },
            limit: { type: 'integer', minimum: 1, maximum: 1000, description: 'Maximum results' },
          },
          required: ['object_type'],
          additionalProperties: false,
        },
        async execute(input, context) {
          return runTool(ctx, 'dbhub_search_objects', input, context)
        },
      })
    })
  },
}
`;

export interface DbhubGatewayPluginOptions {
  instanceDir: string;
  fsPromises?: Pick<typeof fs, 'mkdir' | 'writeFile'>;
}

export const dbhubGatewayPluginDirectoryOf = (instanceDir: string): string =>
  path.join(instanceDir, 'dbhub-gateway', DBHUB_GATEWAY_PLUGIN_ID);

export const materializeDbhubGatewayPlugin = async ({ instanceDir, fsPromises = fs }: DbhubGatewayPluginOptions): Promise<string> => {
  const directory = dbhubGatewayPluginDirectoryOf(instanceDir);
  await fsPromises.mkdir(directory, { recursive: true });
  await fsPromises.writeFile(path.join(directory, 'package.json'), PLUGIN_PACKAGE_JSON, { mode: 0o600 });
  await fsPromises.writeFile(path.join(directory, 'index.js'), PLUGIN_SOURCE, { mode: 0o600 });
  return directory;
};
