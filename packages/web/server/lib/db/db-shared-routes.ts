import { lstat, readFile } from 'node:fs/promises';
import { z } from 'zod';

import type { Application, Request, Response } from '../shared/http-contracts.js';
import { errorCodeOf } from './db-error.js';
import { jsonBody } from './json-body.js';
import { probeDbhubConfigPath } from './dbhub-probe.js';
import {
  createSharedBindingStore,
  MAX_PROJECT_ID_LENGTH,
  MAX_SHARED_DATABASE_LENGTH,
  MAX_SHARED_HOST_LENGTH,
  MAX_SHARED_PASSWORD_LENGTH,
  MAX_SHARED_USERNAME_LENGTH,
  sharedDirectoryOf,
  validateSharedToml,
} from './shared-bindings.js';

const SSL_MODES = ['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;

const inputSchema = z.object({
  alias: z.string().optional(),
  engine: z.enum(['mysql', 'postgresql']),
  host: z.string().max(MAX_SHARED_HOST_LENGTH),
  port: z.string(),
  database: z.string().max(MAX_SHARED_DATABASE_LENGTH),
  username: z.string().max(MAX_SHARED_USERNAME_LENGTH),
  password: z.string().max(MAX_SHARED_PASSWORD_LENGTH),
  sslMode: z.enum(SSL_MODES),
  tomlReadonly: z.string(),
  tomlReadwrite: z.string(),
  projectIds: z.array(z.string().min(1).max(MAX_PROJECT_ID_LENGTH)).optional(),
});

const probeSchema = z.object({
  dbhubVersion: z.string().optional(),
});

const store = () => createSharedBindingStore(sharedDirectoryOf());

const failureStatus = (code: 'invalid' | 'exists' | 'not-found' | 'io'): number =>
  code === 'exists' ? 409 : code === 'not-found' ? 404 : code === 'invalid' ? 400 : 500;

export const registerDbSharedRoutes = (app: Application): void => {
  app.use('/api/db/shared', (_req: Request, res: Response, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/db/shared', (_req: Request, res: Response) => {
    void (async () => {
      try {
        const { definitions, problems } = await store().listStatus();
        res.json({ ok: true, definitions, problems });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not list shared databases' });
      }
    })();
  });

  app.post('/api/db/shared', jsonBody('24kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsed = inputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: 'A valid shared database is required' });
          return;
        }
        const result = await store().create({ ...parsed.data, alias: (parsed.data.alias ?? '').trim().toLowerCase() });
        if (!result.ok) {
          res.status(failureStatus(result.code)).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not create the shared database' });
      }
    })();
  });

  app.put('/api/db/shared/:slug', jsonBody('24kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsed = inputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: 'A valid shared database is required' });
          return;
        }
        const slug = String(req.params.slug ?? '').trim().toLowerCase();
        const result = await store().update(slug, { ...parsed.data, alias: slug });
        if (!result.ok) {
          res.status(failureStatus(result.code)).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not update the shared database' });
      }
    })();
  });

  app.post('/api/db/shared/:slug/probe', jsonBody('4kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const slug = String(req.params.slug ?? '').trim().toLowerCase();
        const parsed = probeSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ ok: false, kind: 'config', error: 'A valid probe request is required' });
          return;
        }
        const definition = await store().read(slug);
        if (!definition) {
          res.status(404).json({ ok: false, kind: 'config', error: 'That shared database does not exist' });
          return;
        }
        try {
          const info = await lstat(definition.readonlyConfigPath);
          if (info.isSymbolicLink() || !info.isFile()) {
            res.status(400).json({ ok: false, kind: 'config', error: 'The shared read-only config is not a regular file' });
            return;
          }
          const problem = validateSharedToml(await readFile(definition.readonlyConfigPath, 'utf8'), true);
          if (problem) {
            res.status(400).json({ ok: false, kind: 'config', error: `Read-only config: ${problem}` });
            return;
          }
        } catch (error) {
          const missing = errorCodeOf(error) === 'ENOENT';
          res.status(400).json({
            ok: false,
            kind: 'config',
            error: missing ? 'The shared read-only config is missing' : 'The shared read-only config is unreadable',
          });
          return;
        }
        const result = await probeDbhubConfigPath({
          configPath: definition.readonlyConfigPath,
          dbhubVersion: parsed.data.dbhubVersion ?? '',
        });
        if (result.ok) {
          res.json(result);
          return;
        }
        res.status(400).json(result);
      } catch (error) {
        res.status(500).json({ ok: false, kind: 'startup', error: error instanceof Error ? error.message : 'Connection test failed' });
      }
    })();
  });

  app.delete('/api/db/shared/:slug', (req: Request, res: Response) => {
    void (async () => {
      try {
        const slug = String(req.params.slug ?? '').trim().toLowerCase();
        const result = await store().remove(slug);
        if (!result.ok) {
          res.status(500).json(result);
          return;
        }
        if (!result.removed) {
          res.status(404).json({ ok: false, error: 'That shared database does not exist' });
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not remove the shared database' });
      }
    })();
  });
};
