import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, test } from 'vitest';
import { z } from 'zod';

import { createHttpOcrEngine, OcrEngineError } from './engine.js';

const addressSchema = z.object({ port: z.number().int() });

let server: Server | null = null;
let base = '';

const listen = async (handler: Parameters<typeof createServer>[1]) => {
  server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = addressSchema.safeParse(server.address());
  if (!address.success) throw new Error('The test server has no TCP address');
  base = `http://127.0.0.1:${address.data.port}`;
  return base;
};

afterEach(async () => {
  if (server) await new Promise((resolve) => server?.close(resolve));
  server = null;
});

const input = (signal = new AbortController().signal) => ({
  bytes: new Uint8Array([1, 2, 3]),
  mimeType: 'image/png',
  languages: ['eng'],
  signal,
});

describe('http OCR engine', () => {
  test('accepts plain text', async () => {
    await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('HTTP 500');
    });
    const engine = createHttpOcrEngine({ endpoint: `${base}/ocr`, apiKey: '' });
    expect(engine).not.toBeNull();
    await expect(engine?.extract(input())).resolves.toEqual({ text: 'HTTP 500', engine: 'http' });
  });

  test('accepts a JSON text field', async () => {
    await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: 'failed' }));
    });
    const engine = createHttpOcrEngine({ endpoint: `${base}/ocr`, apiKey: '' });
    await expect(engine?.extract(input())).resolves.toEqual({ text: 'failed', engine: 'http' });
  });

  test('maps a non-2xx response to an upstream failure', async () => {
    await listen((_req, res) => {
      res.writeHead(500);
      res.end('boom');
    });
    const engine = createHttpOcrEngine({ endpoint: `${base}/ocr`, apiKey: '' });
    const failure = await engine?.extract(input()).catch((error) => error);
    expect(failure).toBeInstanceOf(OcrEngineError);
    // SAFETY: the assertion above establishes the error type at runtime.
    expect((failure as OcrEngineError).code).toBe('upstream');
  });

  test('maps an aborted request to a timeout', async () => {
    await listen(() => { /* never respond */ });
    const controller = new AbortController();
    const engine = createHttpOcrEngine({ endpoint: `${base}/ocr`, apiKey: '' });
    const pending = engine?.extract(input(controller.signal));
    controller.abort();
    const failure = await pending?.catch((error) => error);
    // SAFETY: aborted requests throw OcrEngineError by contract, asserted through the code below.
    expect((failure as OcrEngineError).code).toBe('timeout');
  });

  test('rejects non-http endpoints', () => {
    expect(createHttpOcrEngine({ endpoint: 'file:///etc/passwd', apiKey: '' })).toBeNull();
    expect(createHttpOcrEngine({ endpoint: '', apiKey: '' })).toBeNull();
  });
});
