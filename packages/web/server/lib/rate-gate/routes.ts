import type { Application, ExpressFactory, Request, RequestHandler } from '../shared/http-contracts.js';
import { z } from 'zod';

import type {
  RateGateAcquireAnswer,
  RateGateAcquireInput,
  RateGateHeartbeatAnswer,
  RateGateHeartbeatInput,
  RateGateReleaseInput,
  RateGateReportInput,
  RateGateStatus,
} from './contracts.js';

const acquireSchema = z.object({
  providerID: z.string().min(1),
  modelID: z.string().min(1),
  kind: z.string().min(1).optional(),
  url: z.string().optional(),
  sessionID: z.string().min(1),
  requestKey: z.string().min(1).optional(),
  parentID: z.string().min(1).optional(),
});

const reportSchema = z.object({
  providerID: z.string().min(1),
  sessionID: z.string().min(1),
  accountKey: z.string().min(1).optional(),
  url: z.string().optional(),
  status: z.number().int(),
  retryAfterMs: z.number().finite().nonnegative().optional(),
  remaining: z.union([z.number().finite(), z.string()]).optional(),
  resetAt: z.union([z.number().finite(), z.string()]).optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

const sessionControlSchema = z.object({
  sessionID: z.string().min(1),
  providerID: z.string().min(1).optional(),
  accountKey: z.string().min(1).optional(),
  parentID: z.string().min(1).optional(),
  requestKey: z.string().min(1).optional(),
});

export type RateGateRouteHandlers = {
  authorizeRequest: (req: Pick<Request, 'socket' | 'headers'>) => boolean;
  acquire: (input: RateGateAcquireInput) => Promise<RateGateAcquireAnswer>;
  report: (input: RateGateReportInput) => Promise<void>;
  heartbeat: (input: RateGateHeartbeatInput) => Promise<RateGateHeartbeatAnswer>;
  release: (input: RateGateReleaseInput) => Promise<{ ok: true }>;
  status: () => Promise<RateGateStatus>;
};

export const registerRateGateRoutes = (
  app: Application,
  express: Pick<ExpressFactory, 'json'>,
  handlers: RateGateRouteHandlers,
) => {
  const readJson = express.json({ limit: '16kb' });
  app.post('/api/rate-gate/acquire', readJson, async (req, res) => {
    if (!handlers.authorizeRequest(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const parsed = acquireSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload' });
      return;
    }
    res.json(await handlers.acquire(parsed.data));
  });

  app.post('/api/rate-gate/report', readJson, async (req, res) => {
    if (!handlers.authorizeRequest(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const parsed = reportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload' });
      return;
    }
    await handlers.report(parsed.data);
    res.json({ ok: true });
  });

  app.post('/api/rate-gate/heartbeat', readJson, async (req, res) => {
    if (!handlers.authorizeRequest(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const parsed = sessionControlSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload' });
      return;
    }
    res.json(await handlers.heartbeat(parsed.data));
  });

  app.post('/api/rate-gate/release', readJson, async (req, res) => {
    if (!handlers.authorizeRequest(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const parsed = sessionControlSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_payload' });
      return;
    }
    res.json(await handlers.release(parsed.data));
  });
};

export const registerRateGateStatusRoute = (
  app: Application,
  requireApiAuth: RequestHandler,
  status: () => Promise<RateGateStatus>,
) => {
  app.get('/api/rate-gate/status', requireApiAuth, async (_req, res) => {
    res.json(await status());
  });
};
