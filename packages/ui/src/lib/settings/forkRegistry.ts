import { getNestedRepositoryScanDepth, setNestedRepositoryScanDepth } from '@/lib/nestedRepositoryScanDepth';
import { useUIStore } from '@/stores/useUIStore';
import { configField, field, setUi, uiStore } from './field';
import { parseInsecureGitOriginsText, parseNpmRegistryText } from './forkParsers';
import {
  parseBoolean,
  parseIntegerInRange,
  parseNullableTrimmedString,
  parseOneOf,
  parseStringList,
  parseTextUpTo,
  parseTrimmedString,
  parseTrimmedStringUpTo,
} from './parsers';

export const FORK_SETTINGS = {
  artifactsDirectory: field({ scope: 'instance', parse: parseTrimmedString }),
  worktreeDirectory: field({ scope: 'instance', parse: parseTrimmedStringUpTo(4096) }),
  worktreePerProjectFolder: field({ scope: 'instance', parse: parseBoolean }),

  codegraphEnabled: field({ scope: 'instance', parse: parseBoolean, ui: uiStore('codegraphEnabled', (v) => useUIStore.getState().setCodegraphEnabled(v)) }),

  assumeTextOnlyForUnknownModels: field({ scope: 'instance', parse: parseBoolean, ui: configField('assumeTextOnlyForUnknownModels') }),
  ocrEnabled: field({ scope: 'instance', parse: parseBoolean, ui: configField('ocrEnabled') }),
  ocrEngine: field({ scope: 'instance', parse: parseOneOf(['http']) }),
  ocrEndpoint: field({ scope: 'instance', parse: parseTrimmedStringUpTo(2048) }),
  ocrApiKey: field({ scope: 'instance', secret: true, parse: parseNullableTrimmedString }),
  hasOcrApiKey: field({ scope: 'instance', computed: true, parse: parseBoolean }),
  ocrTimeoutMs: field({ scope: 'instance', parse: parseIntegerInRange(1000, 120000) }),
  ocrLanguages: field({ scope: 'instance', parse: parseStringList }),
  ocrMaxImageBytes: field({ scope: 'instance', parse: parseIntegerInRange(1024, 52428800), ui: configField('ocrMaxImageBytes') }),
  ocrMaxTextChars: field({ scope: 'instance', parse: parseIntegerInRange(100, 200000) }),
  ocrConcurrency: field({ scope: 'instance', parse: parseIntegerInRange(1, 8), ui: configField('ocrConcurrency') }),

  logLevel: field({ scope: 'profile', parse: parseOneOf(['normal', 'debug']), ui: configField('logLevel') }),
  nestedRepositoryScanDepth: field({
    scope: 'profile',
    surfaces: ['web'],
    parse: parseOneOf(['shallow', 'deep', 'all']),
    ui: { read: getNestedRepositoryScanDepth, write: setNestedRepositoryScanDepth, autoSave: false },
  }),
  allowedInsecureGitOrigins: field({
    scope: 'profile',
    parse: parseInsecureGitOriginsText,
    ui: uiStore('allowedInsecureGitOrigins', setUi('allowedInsecureGitOrigins')),
  }),
  npmRegistry: field({
    scope: 'profile',
    parse: parseNpmRegistryText,
    ui: uiStore('npmRegistry', setUi('npmRegistry')),
  }),
  modelRateLimitRequests: field({
    scope: 'profile',
    parse: parseIntegerInRange(1, 10000),
    ui: uiStore('modelRateLimitRequests', setUi('modelRateLimitRequests')),
  }),
  modelRateLimitWindowMinutes: field({
    scope: 'profile',
    parse: parseIntegerInRange(1, 1440),
    ui: uiStore('modelRateLimitWindowMinutes', setUi('modelRateLimitWindowMinutes')),
  }),
  modelRateLimitGateways: field({
    scope: 'profile',
    parse: parseTextUpTo(10_000),
    ui: uiStore('modelRateLimitGateways', setUi('modelRateLimitGateways')),
  }),
} as const;
