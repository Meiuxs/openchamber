import express from 'express';
import { z } from 'zod';

import type { Application, Request, Response } from '../shared/http-contracts.js';
import { createSharedBindingStore, MAX_PROJECT_ID_LENGTH, MAX_SCOPE_PROJECTS, sharedDirectoryOf } from './shared-bindings.js';

const SSL_MODES = ['', 'disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;

const inputSchema = z.object({
  alias: z.string().optional(),
  engine: z.enum(['mysql', 'postgresql']),
  host: z.string(),
  port: z.string(),
  database: z.string(),
  username: z.string(),
  password: z.string(),
  sslMode: z.enum(SSL_MODES),
  tomlReadonly: z.string(),
  tomlReadwrite: z.string(),
  projectIds: z.array(z.string().min(1).max(MAX_PROJECT_ID_LENGTH)).min(1).max(MAX_SCOPE_PROJECTS).optional(),
});

const store = () => createSharedBindingStore(sharedDirectoryOf());

const failureStatus = (code: 'invalid' | 'exists' | 'not-found' | 'io'): number =>
  code === 'exists' ? 409 : code === 'not-found' ? 404 : code === 'invalid' ? 400 : 500;

export const registerDbSharedRoutes = (app: Application): void => {
  // `projectIds` is a visibility rule enforced by the client: the shared
  // library itself needs every definition, so this endpoint returns them all.
  app.get('/api/db/shared', (_req: Request, res: Response) => {
    void (async () => {
      try {
        res.json({ ok: true, definitions: await store().list() });
      } catch (error) {
        res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Could not list shared databases' });
      }
    })();
  });

  app.post('/api/db/shared', express.json({ limit: '24kb' }), (req: Request, res: Response) => {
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

  app.put('/api/db/shared/:slug', express.json({ limit: '24kb' }), (req: Request, res: Response) => {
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
