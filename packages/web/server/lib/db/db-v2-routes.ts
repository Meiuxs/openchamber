import { z } from 'zod';

import { classifySql } from './classifier.js';
import { executeDbTool, executeMaxRowsOf } from './executor.js';
import { jsonBody } from './json-body.js';
import { readDbhubOptions, writeDbhubOptions } from './options.js';
import {
  dbSecretStore,
  enableSharedInProject,
  listProjectState,
  removeProjectBinding,
  removeSharedDefinition,
  resolveBindingForSession,
  saveBindingAsShared,
  saveProjectBinding,
  saveSharedDefinition,
  sharedViewOf,
} from './service.js';
import { sharedSecretsMissing } from './binding-status.js';
import { dbGatewayAvailabilityFor } from './gateway-availability.js';
import { probeProjectBinding, probeSharedDefinition } from './service-probe.js';
import { registerDbTransferRoutes } from './transfer-routes.js';
import { dbhubDataDirOf, readSessionSelection, writeSessionSelection } from './session-selection.js';
import { listSharedEnables, listSharedRecords, writePrimaryId } from './bindings.js';
import {
  probeProjectBindingSsh,
  probeSharedDefinitionSsh,
  type SshProbeCheck,
  type SshProbeKind,
  type SshProbeLayer,
  type SshProbeResult,
} from './ssh-probe.js';
import { scrubText } from './scrub.js';
import { sslCertificateFieldsOf } from './ssl.js';
import {
  DB_ENGINES,
  DB_SSL_MODES,
  type DbBindingInput,
  type DbSharedInput,
} from './types.js';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import type { DbRouteDependencies } from './db-test-routes.js';


const directoryOf = async (req: Request, dependencies: DbRouteDependencies): Promise<{ directory: string } | { error: string }> => {
  const resolved = await dependencies.resolveOptionalProjectDirectory(req);
  if (resolved.error) return { error: resolved.error };
  if (!resolved.directory) return { error: 'A valid project directory is required' };
  return { directory: resolved.directory };
};

const sshInputSchema = z.object({
  host: z.string(),
  port: z.number().int().min(1).max(65535).optional(),
  user: z.string(),
  auth: z.enum(['key', 'password', 'agent']),
  keyPath: z.string().optional(),
  proxyJump: z.string().optional(),
  hostKeyFingerprint: z.string().optional(),
  password: z.string().optional(),
  passphrase: z.string().optional(),
});

const bindingInputSchema = z.object({
  alias: z.string(),
  engine: z.enum(DB_ENGINES),
  host: z.string(),
  port: z.string(),
  database: z.string(),
  username: z.string(),
  password: z.string().optional(),
  sslMode: z.enum(DB_SSL_MODES),
  sslRootCert: z.string().optional(),
  sslCert: z.string().optional(),
  sslKey: z.string().optional(),
  readonly: z.boolean().optional(),
  dbhubVersion: z.string().optional(),
  maxRows: z.number().int().min(0).nullable().optional(),
  queryTimeout: z.number().int().min(1).max(300).optional(),
  ssh: sshInputSchema.nullable().optional(),
  tools: z.object({ explainSql: z.boolean().optional(), healthCheck: z.boolean().optional() }).optional(),
});

const sharedInputSchema = bindingInputSchema.extend({
  projectIds: z.array(z.string().min(1)).optional(),
});

const enableSchema = z.object({
  sharedSlug: z.string().min(1),
  readonly: z.boolean().optional(),
  dbhubVersion: z.string().optional(),
});

const bindingBodySchema = z.union([enableSchema, bindingInputSchema]);

const primaryBodySchema = z.object({
  bindingId: z.string().nullable().optional(),
});

const executeBodySchema = z.object({
  source: z.string().optional(),
  sessionId: z.string().optional(),
  sql: z.string(),
  confirmWrite: z.boolean().optional(),
});

const selectionBodySchema = z.object({
  sessionId: z.string().min(1),
  bindingId: z.string().nullable().optional(),
});

const selectionQuerySchema = z.object({
  sessionId: z.string().min(1),
});

const inputOfParsed = (parsed: z.infer<typeof bindingInputSchema>): DbBindingInput => {
  let ssh: DbBindingInput['ssh'] = null;
  if (parsed.ssh) {
    ssh = {
      host: parsed.ssh.host.trim(),
      port: parsed.ssh.port ?? 22,
      user: parsed.ssh.user.trim(),
      auth: parsed.ssh.auth,
    };
    if (parsed.ssh.keyPath) ssh.keyPath = parsed.ssh.keyPath.trim();
    if (parsed.ssh.proxyJump) ssh.proxyJump = parsed.ssh.proxyJump.trim();
    if (parsed.ssh.hostKeyFingerprint) ssh.hostKeyFingerprint = parsed.ssh.hostKeyFingerprint.trim();
    if (parsed.ssh.password) ssh.password = parsed.ssh.password;
    if (parsed.ssh.passphrase) ssh.passphrase = parsed.ssh.passphrase;
  }
  const input: DbBindingInput = {
    alias: parsed.alias.trim().toLowerCase(),
    engine: parsed.engine,
    host: parsed.host.trim(),
    port: parsed.port.trim(),
    database: parsed.database.trim(),
    username: parsed.username.trim(),
    sslMode: parsed.sslMode,
    ...sslCertificateFieldsOf(parsed),
    readonly: parsed.readonly !== false,
    dbhubVersion: parsed.dbhubVersion || '2.2.0',
    ssh,
  };
  if (parsed.password) input.password = parsed.password;
  if (parsed.maxRows !== undefined) input.maxRows = parsed.maxRows;
  if (parsed.queryTimeout !== undefined) input.queryTimeout = parsed.queryTimeout;
  if (parsed.tools !== undefined) {
    input.tools = {
      explainSql: parsed.tools.explainSql === true,
      healthCheck: parsed.tools.healthCheck === true,
    };
  }
  return input;
};

const sharedInputOf = (data: z.infer<typeof sharedInputSchema>): DbSharedInput => {
  const input: DbSharedInput = inputOfParsed(data);
  if (data.projectIds !== undefined) {
    input.projectIds = data.projectIds.filter((entry) => entry.trim() !== '');
  }
  return input;
};

const bindingInputOf = (data: z.infer<typeof bindingInputSchema>): { ok: true; input: DbBindingInput } | { ok: false; error: string } => {
  if (data.ssh && (!data.ssh.host.trim() || !data.ssh.user.trim())) return { ok: false, error: 'SSH host and user are required' };
  return { ok: true, input: inputOfParsed(data) };
};

const failureStatus = (code: string): number => (code === 'not-found' ? 404 : code === 'exists' ? 409 : 400);

interface SshProbeSuccessBody {
  ok: true;
  detail: string;
  layer?: SshProbeLayer;
  checks?: SshProbeCheck[];
}

interface SshProbeFailureBody {
  ok: false;
  kind: SshProbeKind;
  error: string;
  layer?: SshProbeLayer;
  checks?: SshProbeCheck[];
}

const sendSshProbe = (res: Response, result: SshProbeResult): void => {
  res.setHeader('Cache-Control', 'no-store');
  if (result.ok) {
    const body: SshProbeSuccessBody = { ok: true, detail: result.detail ?? '' };
    if (result.layer) body.layer = result.layer;
    if (result.checks) body.checks = result.checks;
    res.json(body);
    return;
  }
  const body: SshProbeFailureBody = {
    ok: false,
    kind: result.kind ?? 'connection',
    error: result.error ?? 'SSH tunnel test failed',
  };
  if (result.layer) body.layer = result.layer;
  if (result.checks) body.checks = result.checks;
  res.status(400).json(body);
};

export const registerDbV2Routes = (app: Application, dependencies: DbRouteDependencies): void => {
  app.get('/api/db/v2/state', (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.status(400).json({ ok: false, error: directory.error });
          return;
        }
        const state = await listProjectState(directory.directory);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, ...state, gateway: dbGatewayAvailabilityFor(directory.directory) });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not list database bindings') });
      }
    })();
  });

  app.post('/api/db/v2/bindings', jsonBody('24kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.status(400).json({ ok: false, error: directory.error });
          return;
        }
        const parsedBody = bindingBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({ ok: false, error: parsedBody.error.issues[0]?.message ?? 'A valid database binding is required' });
          return;
        }
        if ('sharedSlug' in parsedBody.data && parsedBody.data.sharedSlug) {
          const sharedInput: Parameters<typeof enableSharedInProject>[0] = {
            directory: directory.directory,
            sharedSlug: parsedBody.data.sharedSlug.trim().toLowerCase(),
            readonly: parsedBody.data.readonly !== false,
          };
          if (parsedBody.data.dbhubVersion) sharedInput.dbhubVersion = parsedBody.data.dbhubVersion;
          const sharedResult = await enableSharedInProject(sharedInput);
          res.setHeader('Cache-Control', 'no-store');
          if (!sharedResult.ok) {
            res.status(400).json({ ok: false, error: sharedResult.error });
            return;
          }
          res.json({ ok: true, binding: sharedResult.binding });
          return;
        }
        const parsed = bindingInputSchema.safeParse(req.body);
        const checked = parsed.success ? bindingInputOf(parsed.data) : { ok: false as const, error: 'A valid database binding is required' };
        if (!checked.ok) {
          res.status(400).json({ ok: false, error: checked.error });
          return;
        }
        const result = await saveProjectBinding({ directory: directory.directory, input: checked.input });
        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json({ ok: true, binding: result.binding });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not save database binding') });
      }
    })();
  });

  app.put('/api/db/v2/bindings/:id', jsonBody('24kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.status(400).json({ ok: false, error: directory.error });
          return;
        }
        const id = String(req.params.id ?? '');
        const enables = await listSharedEnables(directory.directory);
        const enable = enables.enables.find((entry) => entry.id === id);
        const updateBodySchema = z.object({
          readonly: z.boolean().optional(),
          dbhubVersion: z.string().optional(),
          disabled: z.boolean().optional(),
          maxRows: z.number().int().min(0).nullable().optional(),
          queryTimeout: z.number().int().min(1).max(300).optional(),
        }).passthrough();
        const parsedBody = updateBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({ ok: false, error: parsedBody.error.issues[0]?.message ?? 'A valid database binding is required' });
          return;
        }
        const body = parsedBody.data;
        res.setHeader('Cache-Control', 'no-store');
        if (enable) {
          const updateInput: Parameters<typeof enableSharedInProject>[0] = {
            directory: directory.directory,
            id,
            sharedSlug: enable.sharedSlug,
            readonly: body.readonly ?? enable.readonly,
            dbhubVersion: body.dbhubVersion || enable.dbhubVersion,
          };
          if (body.disabled !== undefined) updateInput.disabled = body.disabled;
          if (body.maxRows !== undefined) updateInput.maxRows = body.maxRows;
          if (body.queryTimeout !== undefined) updateInput.queryTimeout = body.queryTimeout;
          const result = await enableSharedInProject(updateInput);
          if (!result.ok) {
            res.status(400).json({ ok: false, error: result.error });
            return;
          }
          res.json({ ok: true, binding: result.binding });
          return;
        }
        const parsed = bindingInputSchema.safeParse(req.body);
        const checked = parsed.success ? bindingInputOf(parsed.data) : { ok: false as const, error: 'A valid database binding is required' };
        if (!checked.ok) {
          res.status(400).json({ ok: false, error: checked.error });
          return;
        }
        const result = await saveProjectBinding({ directory: directory.directory, id, input: checked.input });
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json({ ok: true, binding: result.binding });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not update database binding') });
      }
    })();
  });

  app.delete('/api/db/v2/bindings/:id', (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.status(400).json({ ok: false, error: directory.error });
          return;
        }
        const result = await removeProjectBinding({ directory: directory.directory, id: String(req.params.id ?? '') });
        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not remove database binding') });
      }
    })();
  });

  app.post('/api/db/v2/bindings/:id/save-as-shared', jsonBody('8kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.status(400).json({ ok: false, error: directory.error });
          return;
        }
        const bodySchema = z.object({ projectIds: z.array(z.string().min(1)).optional() }).passthrough();
        const parsed = bodySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid shared scope' });
          return;
        }
        const shareInput: Parameters<typeof saveBindingAsShared>[0] = {
          directory: directory.directory,
          id: String(req.params.id ?? ''),
        };
        if (parsed.data.projectIds && parsed.data.projectIds.length > 0) shareInput.projectIds = parsed.data.projectIds;
        const result = await saveBindingAsShared(shareInput);
        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not save the binding as shared') });
      }
    })();
  });

  app.post('/api/db/v2/bindings/:id/probe', (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.status(400).json({ ok: false, kind: 'config', error: directory.error });
          return;
        }
        const result = await probeProjectBinding({ directory: directory.directory, id: String(req.params.id ?? '') });
        res.setHeader('Cache-Control', 'no-store');
        if (result.ok) res.json({ ok: true, detail: result.detail ?? '' });
        else res.status(400).json({ ok: false, kind: result.kind ?? 'connection', error: result.error ?? 'Connection test failed' });
      } catch (error) {
        res.status(500).json({ ok: false, kind: 'startup', error: scrubText(error instanceof Error ? error.message : 'Connection test failed') });
      }
    })();
  });

  app.post('/api/db/v2/bindings/:id/ssh-probe', (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.setHeader('Cache-Control', 'no-store');
          res.status(400).json({ ok: false, kind: 'config', error: directory.error });
          return;
        }
        const result = await probeProjectBindingSsh({ directory: directory.directory, id: String(req.params.id ?? '') });
        sendSshProbe(res, result);
      } catch (error) {
        res.status(500).json({ ok: false, kind: 'startup', error: scrubText(error instanceof Error ? error.message : 'SSH tunnel test failed') });
      }
    })();
  });

  app.put('/api/db/v2/primary', jsonBody('4kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.status(400).json({ ok: false, error: directory.error });
          return;
        }
        const parsedBody = primaryBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({ ok: false, error: parsedBody.error.issues[0]?.message ?? 'A valid binding name is required' });
          return;
        }
        const bindingId = parsedBody.data.bindingId?.trim() ? parsedBody.data.bindingId.trim() : null;
        const state = await listProjectState(directory.directory);
        if (bindingId && !state.bindings.some((binding) => binding.id === bindingId)) {
          res.status(400).json({ ok: false, error: 'That database binding does not exist' });
          return;
        }
        const result = await writePrimaryId(directory.directory, bindingId);
        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json({ ok: true, bindingId });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not save the primary binding') });
      }
    })();
  });

  app.get('/api/db/v2/shared', (_req: Request, res: Response) => {
    void (async () => {
      try {
        const store = dbSecretStore();
        const result = await listSharedRecords();
        const views = [];
        for (const definition of result.definitions) {
          const view = await sharedViewOf(definition, store);
          views.push({ ...view, status: await sharedSecretsMissing(definition, store) ? 'missingSecret' : 'ready' });
        }
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, definitions: views, problems: result.problems });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not list shared databases') });
      }
    })();
  });

  app.post('/api/db/v2/shared', jsonBody('24kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsed = sharedInputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message ?? 'A valid shared database is required' });
          return;
        }
        const result = await saveSharedDefinition({ input: sharedInputOf(parsed.data) });
        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json({ ok: true, definition: result.definition });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not save shared database') });
      }
    })();
  });

  app.put('/api/db/v2/shared/:slug', jsonBody('24kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsed = sharedInputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message ?? 'A valid shared database is required' });
          return;
        }
        const result = await saveSharedDefinition({ slug: String(req.params.slug ?? ''), input: sharedInputOf(parsed.data) });
        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json({ ok: true, definition: result.definition });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not save shared database') });
      }
    })();
  });

  app.delete('/api/db/v2/shared/:slug', (req: Request, res: Response) => {
    void (async () => {
      try {
        const result = await removeSharedDefinition(String(req.params.slug ?? ''));
        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(failureStatus(result.error === 'That shared database does not exist' ? 'not-found' : 'invalid')).json({ ok: false, error: result.error });
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not remove shared database') });
      }
    })();
  });

  app.post('/api/db/v2/shared/:slug/probe', (req: Request, res: Response) => {
    void (async () => {
      try {
        const result = await probeSharedDefinition(String(req.params.slug ?? ''));
        res.setHeader('Cache-Control', 'no-store');
        if (result.ok) res.json({ ok: true, detail: result.detail ?? '' });
        else res.status(400).json({ ok: false, kind: result.kind ?? 'connection', error: result.error ?? 'Connection test failed' });
      } catch (error) {
        res.status(500).json({ ok: false, kind: 'startup', error: scrubText(error instanceof Error ? error.message : 'Connection test failed') });
      }
    })();
  });

  app.post('/api/db/v2/shared/:slug/ssh-probe', (req: Request, res: Response) => {
    void (async () => {
      try {
        const result = await probeSharedDefinitionSsh({ slug: String(req.params.slug ?? '') });
        sendSshProbe(res, result);
      } catch (error) {
        res.status(500).json({ ok: false, kind: 'startup', error: scrubText(error instanceof Error ? error.message : 'SSH tunnel test failed') });
      }
    })();
  });

  app.post('/api/db/v2/execute', jsonBody('128kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await directoryOf(req, dependencies);
        if ('error' in directory) {
          res.status(400).json({ ok: false, error: directory.error });
          return;
        }
        const parsedBody = executeBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({ ok: false, error: parsedBody.error.issues[0]?.message ?? 'A valid SQL query is required' });
          return;
        }
        const body = parsedBody.data;
        const sql = body.sql;
        if (sql.trim() === '') {
          res.status(400).json({ ok: false, error: 'SQL is required' });
          return;
        }
        if (Buffer.byteLength(sql, 'utf8') > 64 * 1024) {
          res.status(400).json({ ok: false, error: 'SQL is too large' });
          return;
        }
        const source = body.source?.trim() ? body.source.trim() : null;
        const sessionId = body.sessionId?.trim() ? body.sessionId.trim() : null;
        const resolved = await resolveBindingForSession({ directory: directory.directory, sessionId, source });
        if (!resolved.ok) {
          res.status(400).json({ ok: false, error: scrubText(resolved.message) });
          return;
        }
        const kind = classifySql(sql);
        const readonly = resolved.binding.readonly || kind === 'read';
        if (!readonly && body.confirmWrite !== true) {
          res.status(400).json({ ok: false, error: 'Write confirmation is required' });
          return;
        }
        const options = await readDbhubOptions();
        const result = await executeDbTool({
          binding: resolved.binding,
          readonlyOverride: readonly,
          tool: 'execute_sql',
          arguments: { sql },
          maxRows: executeMaxRowsOf(resolved.binding.maxRows, options.defaultMaxRows),
        });
        res.setHeader('Cache-Control', 'no-store');
        if (result.ok) {
          res.json(result.messages?.length
            ? { ok: true, statements: result.statements, messages: result.messages }
            : { ok: true, statements: result.statements });
          return;
        }
        const message = scrubText(result.error, [resolved.binding.username, resolved.binding.password, resolved.binding.ssh?.password, resolved.binding.ssh?.passphrase].filter((value): value is string => Boolean(value)));
        if (result.kind === 'request') {
          res.status(400).json({ ok: false, error: message });
          return;
        }
        if (result.kind === 'transport') {
          res.status(502).json({ ok: false, error: message });
          return;
        }
        res.json(result.code ? { ok: false, error: message, code: result.code } : { ok: false, error: message });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'SQL execution failed') });
      }
    })();
  });

  app.get('/api/db/v2/options', (_req: Request, res: Response) => {
    void (async () => {
      try {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, options: await readDbhubOptions(), secretStorage: dbSecretStore().kind });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not read database options') });
      }
    })();
  });

  app.put('/api/db/v2/options', jsonBody('8kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsed = z.object({
          defaultMaxRows: z.number().int().min(0),
          exportDir: z.string(),
          announceAccessPolicy: z.boolean(),
        }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid database options' });
          return;
        }
        const result = await writeDbhubOptions(parsed.data);
        res.setHeader('Cache-Control', 'no-store');
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json({ ok: true, options: result.options, secretStorage: dbSecretStore().kind });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not save database options') });
      }
    })();
  });

  app.get('/api/db/v2/session-selection', (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsedQuery = selectionQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          res.status(400).json({ ok: false, error: 'sessionId is required' });
          return;
        }
        const sessionId = parsedQuery.data.sessionId.trim();
        const bindingId = await readSessionSelection(dbhubDataDirOf(), sessionId);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, bindingId });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not read session selection') });
      }
    })();
  });

  app.put('/api/db/v2/session-selection', jsonBody('4kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsedBody = selectionBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({ ok: false, error: 'sessionId is required' });
          return;
        }
        const sessionId = parsedBody.data.sessionId.trim();
        const bindingId = parsedBody.data.bindingId?.trim() ? parsedBody.data.bindingId.trim() : null;
        if (bindingId) {
          const directory = await directoryOf(req, dependencies);
          if ('error' in directory) {
            res.status(400).json({ ok: false, error: directory.error });
            return;
          }
          const state = await listProjectState(directory.directory);
          if (!state.bindings.some((binding) => binding.id === bindingId)) {
            res.status(400).json({ ok: false, error: 'That database binding does not exist' });
            return;
          }
        }
        await writeSessionSelection(dbhubDataDirOf(), sessionId, bindingId);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ ok: true, bindingId });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not save session selection') });
      }
    })();
  });

  registerDbTransferRoutes(app, dependencies);
};
