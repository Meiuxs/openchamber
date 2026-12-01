import { describe, expect, test } from 'vitest';

import { createSettingsHelpers } from './settings-helpers.js';
import { sanitizeOcrSettings } from './settings-ocr.js';

const helpers = createSettingsHelpers({
  normalizePathForPersistence: (value) => value,
  normalizeDirectoryPath: (value) => value,
  normalizeTunnelBootstrapTtlMs: (value) => value,
  normalizeTunnelSessionTtlMs: (value) => value,
  normalizeTunnelProvider: (value) => value,
  normalizeTunnelMode: (value) => value,
  normalizeOptionalPath: (value) => value,
  normalizeManagedRemoteTunnelHostname: (value) => value,
  normalizeManagedRemoteTunnelPresets: () => undefined,
  normalizeManagedRemoteTunnelPresetTokens: () => undefined,
  sanitizeTypographySizesPartial: () => undefined,
  normalizeStringArray: (input) => input,
  sanitizeModelRefs: () => undefined,
  sanitizeSkillCatalogs: () => undefined,
  sanitizeProjects: () => undefined,
});

describe('sanitizeOcrSettings', () => {
  test('accepts valid values and clamps languages', () => {
    const result = {};
    sanitizeOcrSettings({
      ocrEnabled: true,
      ocrEngine: 'http',
      ocrEndpoint: '  https://ocr.local/api  ',
      ocrApiKey: ' secret ',
      ocrTimeoutMs: 5000,
      ocrLanguages: ['eng', 'chi_sim', ''],
      ocrMaxImageBytes: 2048,
      ocrMaxTextChars: 500,
      ocrConcurrency: 2,
    }, result);
    expect(result).toEqual({
      ocrEnabled: true,
      ocrEngine: 'http',
      ocrEndpoint: 'https://ocr.local/api',
      ocrApiKey: 'secret',
      ocrTimeoutMs: 5000,
      ocrLanguages: ['eng', 'chi_sim'],
      ocrMaxImageBytes: 2048,
      ocrMaxTextChars: 500,
      ocrConcurrency: 2,
    });
  });

  test('drops invalid numbers and engines', () => {
    const result = {};
    sanitizeOcrSettings({ ocrEngine: 'builtin', ocrTimeoutMs: 1, ocrConcurrency: 99 }, result);
    expect(result).toEqual({});
  });

  test('never returns the OCR API key and reports its presence', () => {
    const response = helpers.formatSettingsResponse({ ocrApiKey: 'secret' });
    expect('ocrApiKey' in response).toBe(false);
    expect(response.hasOcrApiKey).toBe(true);
  });
});
