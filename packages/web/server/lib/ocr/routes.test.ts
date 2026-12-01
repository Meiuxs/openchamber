import { once } from 'node:events';

import express from 'express';
import { afterEach, describe, expect, test } from 'vitest';
import { z } from 'zod';

import type { Application } from '../shared/http-contracts.js';
import type { SettingsDocument } from '../settings/settings-helpers.js';
import { createOcrCache, type OcrCache } from './cache.js';
import type { OcrConfig } from './config.js';
import type { OcrEngine } from './engine.js';
import { registerOcrRoutes } from './routes.js';

let server: ReturnType<Application['listen']> | null = null;
let base = '';

const start = async (
  settings: SettingsDocument,
  options: { engine?: OcrEngine | null; cache?: OcrCache; engineFactory?: (config: OcrConfig) => OcrEngine | null } = {},
) => {
  const app: Application = express();
  registerOcrRoutes(app, {
    readSettingsFromDiskMigrated: async () => settings,
    engineFactory: options.engineFactory ?? (() => options.engine ?? null),
    cache: options.cache ?? createOcrCache(),
  });
  const instance = app.listen(0, '127.0.0.1');
  server = instance;
  await once(instance, 'listening');
  const address = z.object({ port: z.number().int() }).safeParse(instance.address());
  if (!address.success) throw new Error('The test server has no TCP address');
  base = `http://127.0.0.1:${address.data.port}`;
};

afterEach(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
  server = null;
  delete process.env.OPENCHAMBER_ENTERPRISE_MODE;
  delete process.env.OPENCHAMBER_OCR_ENDPOINT;
});

const settings = (overrides: Partial<SettingsDocument> = {}): SettingsDocument => ({
  ocrEnabled: true,
  ocrEndpoint: 'http://127.0.0.1/ocr',
  ocrTimeoutMs: 1000,
  ocrLanguages: ['eng'],
  ocrMaxImageBytes: 1024,
  ocrMaxTextChars: 100,
  ...overrides,
});

type OcrRequest = { mimeType: string; data: string; languages?: string[] };

const post = (body: OcrRequest) => fetch(`${base}/api/openchamber/ocr`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const engine = (text: string): OcrEngine => ({ name: 'http', extract: async () => ({ text, engine: 'http' }) });
const request = { mimeType: 'image/png', data: Buffer.from('image-bytes').toString('base64') };

describe('OCR route', () => {
  test('returns extracted text and truncates it', async () => {
    await start(settings(), { engine: engine('a'.repeat(150)) });
    const response = await post(request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ text: 'a'.repeat(100), engine: 'http', truncated: true, characters: 150 });
  });

  test('rejects non-images and bad base64', async () => {
    await start(settings(), { engine: engine('x') });
    expect((await post({ ...request, mimeType: 'text/plain' })).status).toBe(400);
    expect((await post({ ...request, data: 'not base64!' })).status).toBe(400);
  });

  test('rejects oversized images', async () => {
    await start(settings({ ocrMaxImageBytes: 1024 }), { engine: engine('x') });
    const oversized = { ...request, data: Buffer.alloc(2048).toString('base64') };
    expect((await post(oversized)).status).toBe(400);
  });

  test('returns 503 when OCR is disabled or has no engine', async () => {
    await start(settings({ ocrEnabled: false }), { engine: engine('x') });
    expect((await post(request)).status).toBe(503);
    await new Promise((resolve) => server?.close(resolve));
    server = null;
    await start(settings(), { engine: null });
    expect((await post(request)).status).toBe(503);
  });

  test('serves a cache hit without calling the engine again', async () => {
    let calls = 0;
    const counting: OcrEngine = {
      name: 'http',
      extract: async () => {
        calls += 1;
        return { text: 'x', engine: 'http' };
      },
    };
    await start(settings({ ocrMaxTextChars: 100 }), { engine: counting });
    await post(request);
    await post(request);
    expect(calls).toBe(1);
  });

  test('refuses OCR in enterprise mode without a pinned service', async () => {
    process.env.OPENCHAMBER_ENTERPRISE_MODE = '1';
    await start(settings(), { engine: engine('x') });
    const response = await post(request);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: 'enterprise_mode' });
  });

  test('uses the administrator-pinned endpoint in enterprise mode', async () => {
    process.env.OPENCHAMBER_ENTERPRISE_MODE = '1';
    process.env.OPENCHAMBER_OCR_ENDPOINT = 'http://ocr.internal/recognize';
    let seen = '';
    await start(settings({ ocrEndpoint: 'http://user.example/ocr' }), {
      engineFactory: (config) => {
        seen = config.endpoint;
        return engine('x');
      },
    });
    expect((await post(request)).status).toBe(200);
    expect(seen).toBe('http://ocr.internal/recognize');
  });
});
