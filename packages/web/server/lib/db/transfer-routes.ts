import { z } from 'zod';

import { scrubText } from './scrub.js';

import { copyBindingToProject } from './binding-copy.js';
import { jsonBody } from './json-body.js';
import { exportDbTransfer, importDbTransfer } from './transfer.js';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import type { DbRouteDependencies } from './db-test-routes.js';

const directoryOf = async (
  req: Request,
  dependencies: DbRouteDependencies,
): Promise<{ directory: string } | { error: string }> => {
  const resolved = await dependencies.resolveOptionalProjectDirectory(req);
  if (resolved.error) return { error: resolved.error };
  if (!resolved.directory) return { error: 'A valid project directory is required' };
  return { directory: resolved.directory };
};

export const registerDbTransferRoutes = (app: Application, dependencies: DbRouteDependencies): void => {
  app.post('/api/db/v2/transfer/copy', jsonBody('8kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const copySchema = z.object({
          fromDirectory: z.string().min(1),
          bindingId: z.string().min(1),
          toDirectory: z.string().min(1),
          newAlias: z.string().optional(),
          overwrite: z.boolean().optional(),
        });
        const parsed = copySchema.safeParse(req.body);
        res.setHeader('Cache-Control', 'no-store');
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Valid copy details are required' });
          return;
        }
        const copyInput: Parameters<typeof copyBindingToProject>[0] = {
          fromDirectory: parsed.data.fromDirectory,
          bindingId: parsed.data.bindingId,
          toDirectory: parsed.data.toDirectory,
        };
        if (parsed.data.newAlias !== undefined) copyInput.newAlias = parsed.data.newAlias;
        if (parsed.data.overwrite !== undefined) copyInput.overwrite = parsed.data.overwrite;
        const result = await copyBindingToProject(copyInput);
        if (!result.ok) {
          res.status(result.code === 'not_found' ? 404 : 400).json({ ok: false, error: result.error });
          return;
        }
        res.json({ ok: true, binding: result.binding });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not copy the database binding') });
      }
    })();
  });

  app.get('/api/db/v2/export', (req: Request, res: Response) => {
    void (async () => {
      try {
        const parsedQuery = z.object({ scope: z.enum(['project', 'shared']) }).safeParse(req.query);
        res.setHeader('Cache-Control', 'no-store');
        if (!parsedQuery.success) {
          res.status(400).json({ ok: false, error: 'A valid export scope is required' });
          return;
        }
        if (parsedQuery.data.scope === 'project') {
          const directory = await directoryOf(req, dependencies);
          if ('error' in directory) {
            res.status(400).json({ ok: false, error: directory.error });
            return;
          }
          const result = await exportDbTransfer({ scope: 'project', directory: directory.directory });
          if (!result.ok) {
            res.status(400).json({ ok: false, error: result.error });
            return;
          }
          res.json({ ok: true, data: result.data });
          return;
        }
        const result = await exportDbTransfer({ scope: 'shared' });
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json({ ok: true, data: result.data });
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not export databases') });
      }
    })();
  });

  app.post('/api/db/v2/import', jsonBody('128kb'), (req: Request, res: Response) => {
    void (async () => {
      try {
        const importBodySchema = z.object({
          scope: z.enum(['project', 'shared']),
          data: z.unknown(),
          conflict: z.enum(['skip', 'replace']).optional(),
        });
        const parsed = importBodySchema.safeParse(req.body);
        res.setHeader('Cache-Control', 'no-store');
        if (!parsed.success) {
          res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Valid import data is required' });
          return;
        }
        let directory: string | null = null;
        if (parsed.data.scope === 'project') {
          const resolved = await directoryOf(req, dependencies);
          if ('error' in resolved) {
            res.status(400).json({ ok: false, error: resolved.error });
            return;
          }
          directory = resolved.directory;
        }
        const importInput: Parameters<typeof importDbTransfer>[0] = {
          scope: parsed.data.scope,
          data: parsed.data.data,
        };
        if (directory !== null) importInput.directory = directory;
        if (parsed.data.conflict !== undefined) importInput.conflict = parsed.data.conflict;
        const result = await importDbTransfer(importInput);
        if (!result.ok) {
          res.status(400).json({ ok: false, error: result.error });
          return;
        }
        res.json(result);
      } catch (error) {
        res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not import databases') });
      }
    })();
  });
};
