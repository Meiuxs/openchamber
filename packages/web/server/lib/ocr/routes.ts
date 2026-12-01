import express from 'express';
import { z } from 'zod';

import type { Application } from '../shared/http-contracts.js';
import type { SettingsDocument } from '../settings/settings-helpers.js';
import { readEnterprisePolicy } from '../enterprise-mode.js';
import { createOcrCache, ocrCacheKey, type OcrCache } from './cache.js';
import { readOcrConfig, type OcrConfig } from './config.js';
import { createHttpOcrEngine, isHttpOcrEndpointAllowed, OcrEngineError, type OcrEngine } from './engine.js';

const bodySchema = z.object({
  mimeType: z.string().min(1).max(128),
  data: z.string().min(1),
  languages: z.array(z.string().min(1).max(32)).max(8).optional(),
}).strict();

const IMAGE_MIME = /^image\/[a-z0-9.+-]+$/i;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_REQUEST_BYTES = '20mb';

export type OcrRouteDependencies = {
  readSettingsFromDiskMigrated: () => Promise<SettingsDocument>;
  engineFactory?: (config: OcrConfig) => OcrEngine | null;
  cache?: OcrCache;
};

const decodeBase64 = (value: string): Uint8Array | null => {
  if (!BASE64.test(value)) return null;
  return new Uint8Array(Buffer.from(value, 'base64'));
};

const defaultEngineFactory = (config: OcrConfig): OcrEngine | null => createHttpOcrEngine({
  endpoint: config.endpoint,
  apiKey: config.apiKey,
});

export const registerOcrRoutes = (app: Application, dependencies: OcrRouteDependencies): void => {
  const cache = dependencies.cache ?? createOcrCache();
  const engineFactory = dependencies.engineFactory ?? defaultEngineFactory;

  app.post('/api/openchamber/ocr', express.json({ limit: MAX_REQUEST_BYTES }), async (req, res) => {
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid OCR request', code: 'invalid_request' });
      return;
    }
    if (!IMAGE_MIME.test(parsed.data.mimeType)) {
      res.status(400).json({ error: 'Only images can be recognized', code: 'unsupported_media_type' });
      return;
    }
    const bytes = decodeBase64(parsed.data.data);
    if (!bytes) {
      res.status(400).json({ error: 'Invalid base64 image data', code: 'invalid_base64' });
      return;
    }

    let settings: SettingsDocument;
    try {
      settings = await dependencies.readSettingsFromDiskMigrated();
    } catch {
      res.status(500).json({ error: 'Could not read OCR settings', code: 'settings_unavailable' });
      return;
    }
    const config = readOcrConfig(settings);
    if (!config.enabled) {
      res.status(503).json({ error: 'OCR is not enabled', code: 'ocr_disabled' });
      return;
    }
    if (bytes.byteLength > config.maxImageBytes) {
      res.status(400).json({ error: 'The image is too large to recognize', code: 'image_too_large' });
      return;
    }

    const policy = readEnterprisePolicy();
    if (policy.enterpriseMode) {
      const pinned = policy.ocrEndpoint?.trim() ?? '';
      if (!pinned || !isHttpOcrEndpointAllowed(pinned)) {
        res.status(403).json({
          error: 'OCR is not available in enterprise mode without a pinned service',
          code: 'enterprise_mode',
        });
        return;
      }
      config.endpoint = pinned;
    }

    const languages = parsed.data.languages?.length ? parsed.data.languages : config.languages;
    const key = ocrCacheKey(bytes, parsed.data.mimeType, languages);
    const cached = cache.get(key);
    if (cached) {
      res.json(cached);
      return;
    }

    const engine = engineFactory(config);
    if (!engine) {
      res.status(503).json({ error: 'No OCR engine is available', code: 'ocr_unavailable' });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const result = await engine.extract({
        bytes,
        mimeType: parsed.data.mimeType,
        languages,
        signal: controller.signal,
      });
      const truncated = result.text.length > config.maxTextChars;
      const payload = {
        text: truncated ? result.text.slice(0, config.maxTextChars) : result.text,
        engine: result.engine,
        truncated,
        characters: result.text.length,
      };
      cache.set(key, payload);
      res.json(payload);
    } catch (error) {
      if (error instanceof OcrEngineError && error.code === 'timeout') {
        res.status(504).json({ error: error.message, code: error.code });
        return;
      }
      res.status(503).json({
        error: error instanceof Error ? error.message : 'OCR failed',
        code: error instanceof OcrEngineError ? error.code : 'ocr_failed',
      });
    } finally {
      clearTimeout(timer);
    }
  });
};
