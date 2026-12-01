import { z } from 'zod';

import type { SettingsDocument } from '../settings/settings-helpers.js';

export type OcrConfig = {
  enabled: boolean;
  engine: 'http';
  endpoint: string;
  apiKey: string;
  timeoutMs: number;
  languages: string[];
  maxImageBytes: number;
  maxTextChars: number;
};

export const OCR_DEFAULTS = {
  enabled: false,
  engine: 'http' as const,
  endpoint: '',
  apiKey: '',
  timeoutMs: 10_000,
  languages: ['chi_sim', 'eng'],
  maxImageBytes: 10 * 1024 * 1024,
  maxTextChars: 12_000,
};

const settingsSchema = z.object({
  ocrEnabled: z.boolean().catch(OCR_DEFAULTS.enabled),
  ocrEndpoint: z.string().trim().max(2048).catch(OCR_DEFAULTS.endpoint),
  ocrApiKey: z.string().trim().max(4096).catch(OCR_DEFAULTS.apiKey),
  ocrTimeoutMs: z.number().finite().min(1_000).max(120_000).catch(OCR_DEFAULTS.timeoutMs),
  ocrLanguages: z.array(z.string().trim().min(1).max(32)).max(8).catch([]),
  ocrMaxImageBytes: z.number().finite().min(1024).max(50 * 1024 * 1024).catch(OCR_DEFAULTS.maxImageBytes),
  ocrMaxTextChars: z.number().finite().min(100).max(200_000).catch(OCR_DEFAULTS.maxTextChars),
});

export const readOcrConfig = (settings: SettingsDocument): OcrConfig => {
  const parsed = settingsSchema.parse(settings);
  return {
    enabled: parsed.ocrEnabled,
    engine: 'http',
    endpoint: parsed.ocrEndpoint,
    apiKey: parsed.ocrApiKey,
    timeoutMs: parsed.ocrTimeoutMs,
    languages: parsed.ocrLanguages.length > 0 ? parsed.ocrLanguages : OCR_DEFAULTS.languages,
    maxImageBytes: parsed.ocrMaxImageBytes,
    maxTextChars: parsed.ocrMaxTextChars,
  };
};
