import { z } from 'zod';

import { isBoolean, isString } from '../shared/object-guards.js';
import type { SanitizedSettings, SettingsDocument } from './settings-helpers.js';

const OCR_ENDPOINT_MAX_LENGTH = 2048;
const OCR_API_KEY_MAX_LENGTH = 4096;
const OCR_LANGUAGE_MAX_LENGTH = 32;
const OCR_LANGUAGES_MAX = 8;

const integerInRange = (value: SettingsDocument[string], min: number, max: number): number | undefined => {
  const parsed = z.number().int().min(min).max(max).safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

export const sanitizeOcrSettings = (candidate: SettingsDocument, result: SanitizedSettings): void => {
  if (isBoolean(candidate.assumeTextOnlyForUnknownModels)) {
    result.assumeTextOnlyForUnknownModels = candidate.assumeTextOnlyForUnknownModels;
  }
  if (isBoolean(candidate.ocrEnabled)) {
    result.ocrEnabled = candidate.ocrEnabled;
  }
  const engine = z.enum(['http']).safeParse(candidate.ocrEngine);
  if (engine.success) {
    result.ocrEngine = engine.data;
  }
  if (isString(candidate.ocrEndpoint)) {
    const endpoint = candidate.ocrEndpoint.trim();
    if (endpoint.length <= OCR_ENDPOINT_MAX_LENGTH) result.ocrEndpoint = endpoint;
  }
  if (isString(candidate.ocrApiKey)) {
    const apiKey = candidate.ocrApiKey.trim();
    if (apiKey.length <= OCR_API_KEY_MAX_LENGTH) result.ocrApiKey = apiKey;
  }
  const timeoutMs = integerInRange(candidate.ocrTimeoutMs, 1_000, 120_000);
  if (timeoutMs !== undefined) result.ocrTimeoutMs = timeoutMs;
  const maxImageBytes = integerInRange(candidate.ocrMaxImageBytes, 1024, 50 * 1024 * 1024);
  if (maxImageBytes !== undefined) result.ocrMaxImageBytes = maxImageBytes;
  const maxTextChars = integerInRange(candidate.ocrMaxTextChars, 100, 200_000);
  if (maxTextChars !== undefined) result.ocrMaxTextChars = maxTextChars;
  const concurrency = integerInRange(candidate.ocrConcurrency, 1, 8);
  if (concurrency !== undefined) result.ocrConcurrency = concurrency;
  if (Array.isArray(candidate.ocrLanguages)) {
    result.ocrLanguages = candidate.ocrLanguages
      .filter((entry): entry is string => (
        isString(entry) && entry.trim().length > 0 && entry.trim().length <= OCR_LANGUAGE_MAX_LENGTH
      ))
      .map((entry) => entry.trim())
      .slice(0, OCR_LANGUAGES_MAX);
  }
};
