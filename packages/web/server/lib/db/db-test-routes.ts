import { z } from 'zod';

import type { Application, Request, Response } from '../shared/http-contracts.js';
import { dbProbeFieldsSchema, probeDbhubConfigPath, probeDbhubConnection } from './dbhub-probe.js';
import { jsonBody } from './json-body.js';
import { dbConfigPathOf, executeDbSql, parseDbExecuteRequest } from './db-execute.js';
import {
  readPrimaryBinding,
  removeBindingConfig,
  writeBindingConfig,
  writePrimaryBinding,
} from './binding-config.js';

export interface DbRouteDependencies {
  resolveOptionalProjectDirectory: (req: Request) => Promise<{ directory: string | null; error: string | null }>;
}

const probeRequestSchema = z.object({
  alias: z.string(),
  dbhubVersion: z.string().optional(),
});

const bindingRequestSchema = z.object({
  alias: z.string(),
  toml: z.string(),
});

const primaryRequestSchema = z.object({
  alias: z.string().trim().min(1),
});

const PROBE_ALIAS_SLUG = /^[a-z0-9][a-z0-9-]*$/;

type RefusalBody = { ok: false; error: string; kind?: 'config' };

const projectDirectoryOf = async (
  req: Request,
  dependencies: DbRouteDependencies,
): Promise<{ directory: string } | { error: string }> => {
  const resolved = await dependencies.resolveOptionalProjectDirectory(req);
  if (resolved.error) return { error: resolved.error };
  if (!resolved.directory) return { error: 'A valid project directory is required' };
  return { directory: resolved.directory };
};

export const registerDbTestRoutes = (app: Application, dependencies: DbRouteDependencies): void => {
  const refusal = (res: Response, message: string, kind?: 'config') => {
    const body: RefusalBody = { ok: false, error: message };
    if (kind) body.kind = kind;
    res.status(400).json(body);
  };

  app.post('/api/db/test', jsonBody('16kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const body = dbProbeFieldsSchema.safeParse(req.body ?? {});
        if (!body.success) {
          res.status(400).json({ ok: false, kind: 'config', error: 'A dbhub.toml payload is required' });
          return;
        }
        const result = await probeDbhubConnection(body.data);
        if (result.ok) {
          res.json({ ok: true, detail: result.detail });
        } else {
          res.status(400).json(result);
        }
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Connection test failed' });
      }
    })();
  });

  app.post('/api/db/probe', jsonBody('16kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await projectDirectoryOf(req, dependencies);
        if ('error' in directory) {
          refusal(res, directory.error, 'config');
          return;
        }
        const parsed = probeRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          refusal(res, 'A valid binding name is required', 'config');
          return;
        }
        const alias = parsed.data.alias.trim().toLowerCase();
        if (!PROBE_ALIAS_SLUG.test(alias)) {
          refusal(res, 'A valid binding name is required', 'config');
          return;
        }
        const configPath = await dbConfigPathOf(directory.directory, alias);
        if (!configPath) {
          refusal(res, 'That database binding does not exist', 'config');
          return;
        }
        const result = await probeDbhubConfigPath({
          configPath,
          dbhubVersion: parsed.data.dbhubVersion ?? '',
        });
        if (result.ok) {
          res.json(result);
          return;
        }
        res.status(400).json(result);
      } catch (error) {
        res.status(500).json({
          ok: false,
          kind: 'startup',
          error: error instanceof Error ? error.message : 'Connection test failed',
        });
      }
    })();
  });

  app.post('/api/db/execute', jsonBody('128kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await projectDirectoryOf(req, dependencies);
        if ('error' in directory) {
          refusal(res, directory.error);
          return;
        }
        const body = z.json().safeParse(req.body);
        if (!body.success) {
          res.status(400).json({ ok: false, error: 'A valid binding name and SQL are required' });
          return;
        }
        const parsed = parseDbExecuteRequest(body.data);
        if (!parsed.ok) {
          res.status(400).json(parsed);
          return;
        }
        const result = await executeDbSql({ directory: directory.directory, ...parsed.value });
        if (result.ok) {
          res.json(result.messages
            ? { ok: true, statements: result.statements, messages: result.messages }
            : { ok: true, statements: result.statements });
          return;
        }
        if (result.kind === 'request') {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        if (result.kind === 'transport') {
          res.status(502).json({ ok: false, error: result.error });
          return;
        }
        res.json(result.code
          ? { ok: false, error: result.error, code: result.code }
          : { ok: false, error: result.error });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'SQL execution failed' });
      }
    })();
  });

  app.post('/api/db/binding', jsonBody('16kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await projectDirectoryOf(req, dependencies);
        if ('error' in directory) {
          refusal(res, directory.error);
          return;
        }
        const body = bindingRequestSchema.safeParse(req.body ?? {});
        if (!body.success) {
          res.status(400).json({ ok: false, error: 'A valid binding name and dbhub.toml are required' });
          return;
        }
        const alias = body.data.alias.trim().toLowerCase();
        const result = await writeBindingConfig(directory.directory, alias, body.data.toml);
        if (!result.ok) {
          res.status(400).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not write the binding config' });
      }
    })();
  });

  app.delete('/api/db/binding', (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await projectDirectoryOf(req, dependencies);
        if ('error' in directory) {
          refusal(res, directory.error);
          return;
        }
        const aliasQuery = z.string().safeParse(req.query.alias);
        const alias = aliasQuery.success ? aliasQuery.data.trim().toLowerCase() : '';
        const previousPrimary = await readPrimaryBinding(directory.directory);
        const removed = await removeBindingConfig(directory.directory, alias);
        if (!removed.ok) {
          res.status(removed.code === 'invalid' ? 400 : 500).json({ ok: false, error: removed.error });
          return;
        }
        if (removed.removed && previousPrimary === alias) {
          await writePrimaryBinding(directory.directory, null);
        }
        res.json({ ok: true, removed: removed.removed });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not remove the binding config' });
      }
    })();
  });

  app.get('/api/db/primary', (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await projectDirectoryOf(req, dependencies);
        if ('error' in directory) {
          refusal(res, directory.error);
          return;
        }
        res.json({ ok: true, alias: await readPrimaryBinding(directory.directory) });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not read the primary binding' });
      }
    })();
  });

  app.put('/api/db/primary', jsonBody('4kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await projectDirectoryOf(req, dependencies);
        if ('error' in directory) {
          refusal(res, directory.error);
          return;
        }
        const body = primaryRequestSchema.safeParse(req.body ?? {});
        if (!body.success) {
          res.status(400).json({ ok: false, error: 'A valid binding name is required' });
          return;
        }
        const result = await writePrimaryBinding(directory.directory, body.data.alias.trim().toLowerCase());
        if (!result.ok) {
          res.status(400).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not save the primary binding' });
      }
    })();
  });

  app.delete('/api/db/primary', (req: Request, res: Response) => {
    void (async () => {
      try {
        const directory = await projectDirectoryOf(req, dependencies);
        if ('error' in directory) {
          refusal(res, directory.error);
          return;
        }
        const result = await writePrimaryBinding(directory.directory, null);
        if (!result.ok) {
          res.status(400).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not clear the primary binding' });
      }
    })();
  });
};
