import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import type { Application } from '../shared/http-contracts.js';
import type { CodeGraphService } from './service.js';

export type CodeGraphRouteDependencies = {
  service: Pick<CodeGraphService, 'status' | 'setDecision' | 'index'>;
  isKnownDirectory: (directory: string) => Promise<boolean>;
};

const statusQuerySchema = z.object({ directory: z.string().trim().min(1) });

const indexBodySchema = z.object({
  directory: z.string().trim().min(1),
  targets: z.array(z.string().trim().min(1)).min(1),
});

const decisionBodySchema = z.object({
  directory: z.string().trim().min(1),
  decision: z.enum(['indexed', 'skipped', 'dismissed']),
});

const realPath = (target: string) => {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
};

type ErrorBody = { error: { code: 'not_found' | 'invalid_request'; message: string } };
type JsonResponder = { status: (code: number) => { json: (body: ErrorBody) => void } };

const sendError = (res: JsonResponder, code: number, message: string) => {
  res.status(code).json({ error: { code: code === 404 ? 'not_found' : 'invalid_request', message } });
};

const insideBase = (base: string, targets: string[]) => {
  const resolvedBase = realPath(base);
  return targets.every((target) => {
    const resolved = realPath(target);
    return resolved === resolvedBase || resolved.startsWith(`${resolvedBase}${path.sep}`);
  });
};

export const registerCodeGraphRoutes = (app: Application, { service, isKnownDirectory }: CodeGraphRouteDependencies) => {
  app.get('/api/codegraph/status', async (req, res) => {
    const parsed = statusQuerySchema.safeParse(req.query);
    if (!parsed.success) return sendError(res, 400, 'directory is required');
    const { directory } = parsed.data;
    if (!(await isKnownDirectory(directory))) return sendError(res, 404, 'unknown project directory');
    const current = await service.status(directory);
    if (current.resolution.kind === 'empty' && current.resolution.eligible && current.decision === null && current.phase === 'idle') {
      void service.index(directory, [current.resolution.base]).catch(() => {});
    }
    res.json(current);
  });

  app.post('/api/codegraph/index', async (req, res) => {
    const parsed = indexBodySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'directory and a non-empty targets array are required');
    const { directory, targets } = parsed.data;
    if (!(await isKnownDirectory(directory))) return sendError(res, 404, 'unknown project directory');
    if (!insideBase(directory, targets)) return sendError(res, 400, 'index targets must stay inside the project directory');
    res.json(await service.index(directory, targets));
  });

  app.post('/api/codegraph/decision', async (req, res) => {
    const parsed = decisionBodySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'decision must be indexed, skipped or dismissed');
    const { directory, decision } = parsed.data;
    if (!(await isKnownDirectory(directory))) return sendError(res, 404, 'unknown project directory');
    await service.setDecision(directory, decision);
    res.json(await service.status(directory));
  });
};
