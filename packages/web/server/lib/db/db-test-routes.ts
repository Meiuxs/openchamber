import type { Application, Request, Response } from '../shared/http-contracts.js';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';

import { dbProbeFieldsSchema, probeDbhubConfigPath, probeDbhubConnection } from './dbhub-probe.js';
import { dbConfigPathOf, executeDbSql, parseDbExecuteRequest } from './db-execute.js';
import {
  readPrimaryBinding,
  removeBindingConfig,
  writeBindingConfig,
  writePrimaryBinding,
} from './binding-config.js';

const directoryOf = (req: Request): string => {
  const raw = req.get('x-opencode-directory');
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

const probeRequestSchema = z.object({
  alias: z.string(),
  dbhubVersion: z.string().optional(),
});

const bindingRequestSchema = z.object({
  alias: z.string(),
  toml: z.string(),
});

const primaryRequestSchema = z.object({
  alias: z.string().nullable().optional(),
});

const PROBE_ALIAS_SLUG = /^[a-z0-9][a-z0-9-]*$/;

export const registerDbTestRoutes = (app: Application): void => {
  app.post('/api/db/test', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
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

  app.post('/api/db/probe', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    void (async () => {
      const refuse = (error: string) => {
        res.status(400).json({ ok: false, kind: 'config', error });
      };
      try {
        const directory = directoryOf(req);
        if (!path.isAbsolute(directory)) {
          refuse('A valid project directory is required');
          return;
        }
        const parsed = probeRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          refuse('A valid binding name is required');
          return;
        }
        const alias = parsed.data.alias.trim().toLowerCase();
        if (!PROBE_ALIAS_SLUG.test(alias)) {
          refuse('A valid binding name is required');
          return;
        }
        const configPath = await dbConfigPathOf(directory, alias);
        if (!configPath) {
          refuse('That database binding does not exist');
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

  app.post('/api/db/execute', express.json({ limit: '128kb' }), (req: Request, res: Response) => {
    void (async () => {
      try {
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
        const result = await executeDbSql({ directory: directoryOf(req), ...parsed.value });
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

  app.post('/api/db/binding', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    void (async () => {
      try {
        const body = bindingRequestSchema.safeParse(req.body ?? {});
        if (!body.success) {
          res.status(400).json({ ok: false, error: 'A valid binding name and dbhub.toml are required' });
          return;
        }
        const alias = body.data.alias.trim().toLowerCase();
        const result = await writeBindingConfig(directoryOf(req), alias, body.data.toml);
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
        const aliasQuery = z.string().safeParse(req.query.alias);
        const alias = aliasQuery.success ? aliasQuery.data.trim().toLowerCase() : '';
        const directory = directoryOf(req);
        const removed = await removeBindingConfig(directory, alias);
        if (removed && (await readPrimaryBinding(directory)) === alias) {
          await writePrimaryBinding(directory, null);
        }
        res.json({ ok: true, removed });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not remove the binding config' });
      }
    })();
  });

  app.get('/api/db/primary', (req: Request, res: Response) => {
    void (async () => {
      try {
        res.json({ ok: true, alias: await readPrimaryBinding(directoryOf(req)) });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not read the primary binding' });
      }
    })();
  });

  app.put('/api/db/primary', express.json({ limit: '4kb' }), (req: Request, res: Response) => {
    void (async () => {
      try {
        const body = primaryRequestSchema.safeParse(req.body ?? {});
        if (!body.success) {
          res.status(400).json({ ok: false, error: 'A valid binding name is required' });
          return;
        }
        const requested = body.data.alias?.trim().toLowerCase() ?? '';
        const result = await writePrimaryBinding(directoryOf(req), requested === '' ? null : requested);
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
};
