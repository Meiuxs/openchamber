import { z } from 'zod';

import { scrubText } from './scrub.js';

import type { Application, Request, Response } from '../shared/http-contracts.js';
import { jsonBody } from './json-body.js';
import {
  getDbhubRuntimeStatus,
  sanitizeDbhubInstallError,
  startDbhubRuntimeInstall,
  type DbhubRuntimeInstallRequest,
  type DbhubRuntimeStatus,
} from './runtime-install.js';

export interface DbRuntimeRouteDependencies {
  getStatus?: (env?: NodeJS.ProcessEnv) => DbhubRuntimeStatus;
  startInstall?: (request: DbhubRuntimeInstallRequest) => DbhubRuntimeStatus;
}

const installBodySchema = z.object({
  registry: z.literal('npmmirror').optional(),
}).strict();

const sanitizedState = (state: DbhubRuntimeStatus): DbhubRuntimeStatus => {
  if (state.error === undefined) return state;
  return { ...state, error: sanitizeDbhubInstallError(state.error) };
};

const requestOf = (body: z.infer<typeof installBodySchema>): DbhubRuntimeInstallRequest =>
  body.registry === undefined ? {} : { registry: body.registry };

export const registerDbRuntimeRoutes = (app: Application, dependencies: DbRuntimeRouteDependencies = {}): void => {
  const getStatus = dependencies.getStatus ?? getDbhubRuntimeStatus;
  const startInstall = dependencies.startInstall ?? startDbhubRuntimeInstall;

  app.use('/api/db/v2/runtime', (_req: Request, res: Response, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/db/v2/runtime', (_req: Request, res: Response) => {
    try {
      res.json({ ok: true, state: sanitizedState(getStatus()) });
    } catch (error) {
      res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not read dbhub runtime status') });
    }
  });

  app.post('/api/db/v2/runtime/install', jsonBody('4kb'), (req: Request, res: Response) => {
    const parsed = installBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message ?? 'A valid dbhub install request is required' });
      return;
    }
    try {
      const state = startInstall(requestOf(parsed.data));
      res.json({ ok: true, state: sanitizedState(state) });
    } catch (error) {
      res.status(500).json({ ok: false, error: scrubText(error instanceof Error ? error.message : 'Could not start the dbhub installation') });
    }
  });
};
