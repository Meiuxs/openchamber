import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { registerCodeGraphRoutes } from './routes.js';

const buildStatus = (directory) => ({
  directory,
  resolution: { kind: 'empty', base: directory, eligible: false },
  phase: 'idle',
  decision: null,
  error: null,
});

const createApp = ({ known = true, eligible = false, runtimeFound = true, service: override = null, canAutoIndex } = {}) => {
  const service = override ?? {
    status: vi.fn(async (directory) => ({ ...buildStatus(directory), resolution: { kind: 'empty', base: directory, eligible } })),
    setDecision: vi.fn(async () => {}),
    index: vi.fn(async (directory) => buildStatus(directory)),
    reindex: vi.fn(async (directory) => buildStatus(directory)),
    cleanup: vi.fn(async (directory) => buildStatus(directory)),
  };
  const app = express();
  app.use(express.json());
  registerCodeGraphRoutes(app, {
    service,
    isKnownDirectory: async () => known,
    canAutoIndex,
    runtimeInfo: () => ({
      found: runtimeFound,
      source: runtimeFound ? 'managed' : null,
      version: runtimeFound ? '1.6.7' : null,
      minVersion: '1.6.3',
      recommendedVersion: '1.6.7',
      outdated: false,
      node: { binary: '/n', version: '24.19.0', source: 'host', supported: true },
      registry: { url: null, source: 'default', required: false },
    }),
  });
  return { app, service };
};

const statusOf = (app, directory) => request(app).get('/api/codegraph/status').query({ directory });

describe('codegraph routes', () => {
  it('rejects an unknown project directory', async () => {
    const { app, service } = createApp({ known: false });
    const response = await statusOf(app, '/unknown');
    expect(response.status).toBe(404);
    expect(service.status).not.toHaveBeenCalled();
  });

  it('returns the status for a known directory', async () => {
    const { app } = createApp();
    const response = await statusOf(app, '/project');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ directory: '/project', phase: 'idle' });
  });

  it('builds an index for a Git project that has none, without asking', async () => {
    const { app, service } = createApp({ eligible: true });
    const response = await statusOf(app, '/project');
    expect(response.status).toBe(200);
    expect(service.index).toHaveBeenCalledWith('/project', ['/project']);
  });

  it('does not auto-index when no CLI is available', async () => {
    const { app, service } = createApp({ eligible: true, runtimeFound: false });
    const response = await statusOf(app, '/project');
    expect(response.status).toBe(200);
    expect(service.index).not.toHaveBeenCalled();
  });

  it('does not auto-index when CodeGraph is disabled by settings or policy', async () => {
    const { app, service } = createApp({ eligible: true, canAutoIndex: async () => false });
    const response = await statusOf(app, '/project');
    expect(response.status).toBe(200);
    expect(service.index).not.toHaveBeenCalled();
  });

  it('rejects index targets outside the project directory', async () => {
    const { app, service } = createApp();
    const response = await request(app)
      .post('/api/codegraph/index')
      .send({ directory: '/project', targets: ['/etc'] });
    expect(response.status).toBe(400);
    expect(service.index).not.toHaveBeenCalled();
  });

  it('accepts index targets inside the project directory', async () => {
    const { app, service } = createApp();
    const response = await request(app)
      .post('/api/codegraph/index')
      .send({ directory: '/project', targets: ['/project/api'] });
    expect(response.status).toBe(200);
    expect(service.index).toHaveBeenCalledWith('/project', ['/project/api']);
  });

  it('requires a root for reindex and cleanup', async () => {
    const { app } = createApp();
    expect((await request(app).post('/api/codegraph/reindex').send({ directory: '/project' })).status).toBe(400);
    expect((await request(app).post('/api/codegraph/cleanup').send({ directory: '/project', confirm: true })).status).toBe(400);
  });

  it('reports a root the service refuses', async () => {
    const service = {
      status: vi.fn(),
      setDecision: vi.fn(),
      index: vi.fn(),
      reindex: vi.fn(async () => { throw new Error('this root is not part of the project'); }),
      cleanup: vi.fn(),
    };
    const { app } = createApp({ service });
    const response = await request(app).post('/api/codegraph/reindex').send({ directory: '/project', root: '/elsewhere' });
    expect(response.status).toBe(400);
    expect(response.body.error.message).toContain('not part of the project');
  });

  it('accepts an index root above the opened directory', async () => {
    const { app, service } = createApp();
    const response = await request(app).post('/api/codegraph/reindex').send({ directory: '/project/packages/app', root: '/project' });
    expect(response.status).toBe(200);
    expect(service.reindex).toHaveBeenCalledWith('/project/packages/app', '/project');
  });

  it('requires a confirmed cleanup with a root', async () => {
    const { app, service } = createApp();
    expect((await request(app).post('/api/codegraph/cleanup').send({ directory: '/project', root: '/project' })).status).toBe(400);
    expect((await request(app).post('/api/codegraph/cleanup').send({ directory: '/project', confirm: true })).status).toBe(400);
    expect((await request(app).post('/api/codegraph/cleanup').send({ directory: '/project', root: '/project', confirm: true })).status).toBe(200);
    expect(service.cleanup).toHaveBeenCalledWith('/project', '/project');
  });

  it('rejects an unknown decision value', async () => {
    const { app, service } = createApp();
    const response = await request(app)
      .post('/api/codegraph/decision')
      .send({ directory: '/project', decision: 'maybe' });
    expect(response.status).toBe(400);
    expect(service.setDecision).not.toHaveBeenCalled();
  });

  it('stores a skipped decision', async () => {
    const { app, service } = createApp();
    const response = await request(app)
      .post('/api/codegraph/decision')
      .send({ directory: '/project', decision: 'skipped' });
    expect(response.status).toBe(200);
    expect(service.setDecision).toHaveBeenCalledWith('/project', 'skipped');
  });
});
