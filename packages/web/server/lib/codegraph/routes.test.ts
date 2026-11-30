import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { registerCodeGraphRoutes } from './routes.js';
import { CodeGraphInstallError } from './install-service.js';
import type { CodeGraphInstaller } from './install-service.js';
import type { CodeGraphRuntimePayload } from './contracts.js';

const runtime = {
  found: false,
  source: null,
  version: null,
  minVersion: '1.6.3',
  recommendedVersion: '1.6.7',
  outdated: false,
  node: { binary: '/node', version: '24.1.0', source: 'host' as const, supported: true },
  registry: { url: 'https://mirror.example/', source: 'policy' as const, required: true },
};

const payload = (): CodeGraphRuntimePayload => ({
  runtime,
  install: { state: 'idle', jobId: null, version: null, startedAt: null, finishedAt: null, error: null, lines: [] },
  npm: { found: true, command: 'npm' },
  managed: { activeVersion: null, versions: [] },
  policy: { enterpriseMode: true, installAllowed: true, reason: null },
});

const buildService = () => ({
  status: vi.fn(async (directory: string) => ({
    directory,
    resolution: { kind: 'empty' as const, base: directory, eligible: true },
    phase: 'idle' as const,
    decision: null,
    error: null,
  })),
  setDecision: vi.fn(async () => {}),
  index: vi.fn(async (directory: string) => ({
    directory,
    resolution: { kind: 'empty' as const, base: directory, eligible: true },
    phase: 'idle' as const,
    decision: null,
    error: null,
  })),
  reindex: vi.fn(),
  cleanup: vi.fn(),
});

type InstallerStub = Pick<CodeGraphInstaller, 'info' | 'install' | 'cancel' | 'uninstall'>;

const buildInstaller = (overrides: Partial<InstallerStub> = {}): InstallerStub => ({
  info: vi.fn(() => payload()),
  install: vi.fn(() => ({ jobId: 'job-1', state: 'installing' as const, version: '1.6.7', registry: { url: 'https://mirror.example/', source: 'policy' as const } })),
  cancel: vi.fn(() => ({ state: 'installing' as const })),
  uninstall: vi.fn(async () => ({ runtime, managed: { activeVersion: null, versions: [] } })),
  ...overrides,
});

const createApp = ({
  installer = buildInstaller(),
  installState,
  runtimeFound = true,
}: {
  installer?: InstallerStub | null;
  installState?: () => 'idle' | 'installing' | 'done' | 'failed' | 'cancelled';
  runtimeFound?: boolean;
} = {}) => {
  const service = buildService();
  const app = express();
  app.use(express.json());
  registerCodeGraphRoutes(app, {
    service,
    isKnownDirectory: async () => true,
    runtimeInfo: () => ({ ...runtime, found: runtimeFound, source: runtimeFound ? 'managed' : null }),
    installer: installer ?? undefined,
    installState,
  });
  return { app, service, installer };
};

describe('runtime routes', () => {
  it('returns the runtime payload with install, npm, managed and policy', async () => {
    const { app } = createApp();
    const response = await request(app).get('/api/codegraph/runtime');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      runtime: { found: false, recommendedVersion: '1.6.7' },
      install: { state: 'idle' },
      npm: { found: true },
      managed: { activeVersion: null },
      policy: { enterpriseMode: true, installAllowed: true },
    });
  });

  it('starts an install and answers 202', async () => {
    const { app, installer } = createApp();
    const response = await request(app).post('/api/codegraph/install').send({ version: '1.6.7' });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ jobId: 'job-1', state: 'installing', version: '1.6.7' });
    expect(installer?.install).toHaveBeenCalledWith('1.6.7');
  });

  it('answers 409 while another install is running', async () => {
    const { app } = createApp({
      installer: buildInstaller({
        install: vi.fn(() => {
          throw new CodeGraphInstallError('install-in-progress', 'Another CodeGraph install is already running.');
        }),
      }),
    });
    const response = await request(app).post('/api/codegraph/install').send({});

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('install-in-progress');
  });

  it('answers 400 when npm is missing', async () => {
    const { app } = createApp({
      installer: buildInstaller({
        install: vi.fn(() => {
          throw new CodeGraphInstallError('npm-missing', 'npm was not found on PATH.');
        }),
      }),
    });
    const response = await request(app).post('/api/codegraph/install').send({});

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('npm-missing');
  });

  it('cancels the running install', async () => {
    const { app, installer } = createApp();
    const response = await request(app).post('/api/codegraph/install/cancel').send({});

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ state: 'installing' });
    expect(installer?.cancel).toHaveBeenCalled();
  });

  it('uninstalls a managed version', async () => {
    const { app, installer } = createApp();
    const response = await request(app).post('/api/codegraph/uninstall').send({ version: '1.6.7' });

    expect(response.status).toBe(200);
    expect(installer?.uninstall).toHaveBeenCalledWith('1.6.7');
  });

  it('answers 404 for a version that is not managed', async () => {
    const { app } = createApp({
      installer: buildInstaller({
        uninstall: vi.fn(async () => {
          throw new CodeGraphInstallError('not-managed', 'Only a managed CodeGraph version can be removed.');
        }),
      }),
    });
    const response = await request(app).post('/api/codegraph/uninstall').send({ version: '1.0.0' });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('not-managed');
  });
});

describe('auto index gate', () => {
  it('does not auto index while an install is running', async () => {
    const { app, service } = createApp({ installState: () => 'installing' });
    const response = await request(app).get('/api/codegraph/status').query({ directory: '/project' });

    expect(response.status).toBe(200);
    expect(service.index).not.toHaveBeenCalled();
  });
});
