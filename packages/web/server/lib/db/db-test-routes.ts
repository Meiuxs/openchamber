import type { Application, Request, Response } from '../shared/http-contracts.js';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';

import { probeDbhubConfigPath, probeDbhubConnection, type DbProbeFields } from './dbhub-probe.js';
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

const PROBE_ALIAS_SLUG = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Database binding routes.
 *
 * POST /api/db/test     — one-shot dbhub probe against the candidate TOML.
 * POST /api/db/probe    — one-shot dbhub probe against an entry that already
 *                         exists in the project, so it tests exactly the
 *                         `--config` the MCP process will load.
 * POST /api/db/binding  — writes the TOML the binding's command will load and
 *                         answers with its absolute path.
 * DELETE /api/db/binding — removes it again (binding deleted or renamed).
 *
 * Nothing here is a general file-write API: the path is fixed to
 * `<project>/.opencode/dbhub/<slug>.toml` and the slug is validated.
 */
export const registerDbTestRoutes = (app: Application): void => {
  app.post('/api/db/test', express.json({ limit: '16kb' }), (req: Request, res: Response) => {
    void (async () => {
      try {
        const body = (req.body ?? {}) as DbProbeFields;
        const result = await probeDbhubConnection(body);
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
        const body = (req.body ?? {}) as { alias?: unknown; toml?: unknown };
        const alias = typeof body.alias === 'string' ? body.alias.trim().toLowerCase() : '';
        const toml = typeof body.toml === 'string' ? body.toml : '';
        const result = await writeBindingConfig(directoryOf(req), alias, toml);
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
        const alias = typeof req.query.alias === 'string' ? req.query.alias.trim().toLowerCase() : '';
        const directory = directoryOf(req);
        const removed = await removeBindingConfig(directory, alias);
        // A deleted binding cannot stay the project default.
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
        const body = (req.body ?? {}) as { alias?: unknown };
        const alias = typeof body.alias === 'string' && body.alias.trim() !== ''
          ? body.alias.trim().toLowerCase()
          : null;
        const result = await writePrimaryBinding(directoryOf(req), alias);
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
