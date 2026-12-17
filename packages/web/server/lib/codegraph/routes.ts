import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import type { Application } from '../shared/http-contracts.js';
import type { CodeGraphInstallInfo, CodeGraphRuntimeInfo } from './contracts.js';
import type { CodeGraphInstaller } from './install-service.js';
import { CodeGraphInstallError } from './install-service.js';
import type { CodeGraphService } from './service.js';

type CodeGraphInstallRoutes = Pick<CodeGraphInstaller, 'info' | 'install' | 'cancel' | 'uninstall'>;

export type CodeGraphRouteDependencies = {
  service: Pick<CodeGraphService, 'status' | 'setDecision' | 'index' | 'reindex' | 'cleanup'>;
  isKnownDirectory: (directory: string) => Promise<boolean>;
  runtimeInfo: () => CodeGraphRuntimeInfo;
  installer?: CodeGraphInstallRoutes;
  installState?: () => CodeGraphInstallInfo['state'];
  refreshRuntime?: () => Promise<void>;
  canAutoIndex?: () => Promise<boolean>;
};

const statusQuerySchema = z.object({ directory: z.string().trim().min(1) });

const indexBodySchema = z.object({
  directory: z.string().trim().min(1),
  targets: z.array(z.string().trim().min(1)).min(1),
});

const targetBodySchema = z.object({
  directory: z.string().trim().min(1),
  root: z.string().trim().min(1),
});

const cleanupBodySchema = targetBodySchema.extend({ confirm: z.literal(true) });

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

type ErrorBody = { error: { code: string; message: string } };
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

const installBodySchema = z.object({
  version: z.string().trim().min(1).optional(),
});

const sendInstallError = (res: JsonResponder, cause: unknown) => {
  const code = cause instanceof CodeGraphInstallError ? cause.code : null;
  const message = cause instanceof Error ? cause.message : 'CodeGraph install failed';
  const status = code === 'install-in-progress'
    ? 409
    : code === 'not-managed'
      ? 404
      : code === 'npm-failed' || code === 'install-timeout' || code === 'registry-host-mismatch' || code === 'verify-failed'
        ? 500
        : 400;
  res.status(status).json({ error: { code: code ?? 'invalid_request', message } });
};

export const registerCodeGraphRoutes = (
  app: Application,
  { service, isKnownDirectory, runtimeInfo, installer, installState, refreshRuntime, canAutoIndex }: CodeGraphRouteDependencies,
) => {
  if (installer) {
    app.get('/api/codegraph/runtime', async (_req, res) => {
      if (refreshRuntime) await refreshRuntime().catch(() => undefined);
      res.json(installer.info());
    });

    app.post('/api/codegraph/install', (req, res) => {
      const parsed = installBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return sendError(res, 400, 'version must be a non-empty string');
      try {
        res.status(202).json(installer.install(parsed.data.version));
      } catch (error) {
        sendInstallError(res, error);
      }
    });

    app.post('/api/codegraph/install/cancel', (_req, res) => {
      res.json(installer.cancel());
    });

    app.post('/api/codegraph/uninstall', async (req, res) => {
      const parsed = installBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) return sendError(res, 400, 'version must be a non-empty string');
      try {
        res.json(await installer.uninstall(parsed.data.version));
      } catch (error) {
        sendInstallError(res, error);
      }
    });
  }

  app.get('/api/codegraph/status', async (req, res) => {
    const parsed = statusQuerySchema.safeParse(req.query);
    if (!parsed.success) return sendError(res, 400, 'directory is required');
    const { directory } = parsed.data;
    if (!(await isKnownDirectory(directory))) return sendError(res, 404, 'unknown project directory');
    const current = await service.status(directory);
    const runtime = runtimeInfo();
    const autoIndexAllowed = canAutoIndex ? await canAutoIndex().catch(() => false) : true;
    const canIndex = autoIndexAllowed && runtime.found && runtime.node.supported && installState?.() !== 'installing';
    if (canIndex && current.resolution.kind === 'empty' && current.resolution.eligible && current.decision === null && current.phase === 'idle') {
      void service.index(directory, [current.resolution.base]).catch(() => {});
    }
    res.json(current);
  });

  app.post('/api/codegraph/reindex', async (req, res) => {
    const parsed = targetBodySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'directory and root are required');
    const { directory, root } = parsed.data;
    if (!(await isKnownDirectory(directory))) return sendError(res, 404, 'unknown project directory');
    try {
      res.json(await service.reindex(directory, root));
    } catch (error) {
      sendError(res, 400, error instanceof Error ? error.message : 'reindex failed');
    }
  });

  app.post('/api/codegraph/cleanup', async (req, res) => {
    const parsed = cleanupBodySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'directory, root and confirm:true are required');
    const { directory, root } = parsed.data;
    if (!(await isKnownDirectory(directory))) return sendError(res, 404, 'unknown project directory');
    try {
      res.json(await service.cleanup(directory, root));
    } catch (error) {
      sendError(res, 400, error instanceof Error ? error.message : 'cleanup failed');
    }
  });

  app.post('/api/codegraph/index', async (req, res) => {
    const parsed = indexBodySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'directory and a non-empty targets array are required');
    const { directory, targets } = parsed.data;
    if (!(await isKnownDirectory(directory))) return sendError(res, 404, 'unknown project directory');
    if (!insideBase(directory, targets)) return sendError(res, 400, 'index targets must stay inside the project directory');
    try {
      res.json(await service.index(directory, targets));
    } catch (error) {
      sendError(res, 400, error instanceof Error ? error.message : 'index failed');
    }
  });

  app.post('/api/codegraph/decision', async (req, res) => {
    const parsed = decisionBodySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'decision must be indexed, skipped or dismissed');
    const { directory, decision } = parsed.data;
    if (!(await isKnownDirectory(directory))) return sendError(res, 404, 'unknown project directory');
    try {
      await service.setDecision(directory, decision);
      res.json(await service.status(directory));
    } catch (error) {
      sendError(res, 400, error instanceof Error ? error.message : 'decision failed');
    }
  });
};
