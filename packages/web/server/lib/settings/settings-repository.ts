import { isString } from '../shared/object-guards.js';
import type { SanitizedSettings, SettingsDocument } from './settings-helpers.js';

const NESTED_REPOSITORY_SCAN_DEPTHS = new Set(['shallow', 'deep', 'all']);

const normalizeNpmRegistry = (value: string): string | null => {
  if (!value) return '';
  try {
    const registry = new URL(value);
    if (registry.protocol !== 'https:' && registry.protocol !== 'http:') return null;
    if (registry.username || registry.password || registry.search || registry.hash) return null;
    if (registry.pathname.includes('*')) return null;
    return `${registry.protocol}//${registry.host}${registry.pathname.replace(/\/+$/, '')}/`;
  } catch {
    return null;
  }
};

export const sanitizeRepositorySettings = (candidate: SettingsDocument, result: SanitizedSettings): void => {
  if (isString(candidate.nestedRepositoryScanDepth)) {
    const depth = candidate.nestedRepositoryScanDepth.trim();
    if (NESTED_REPOSITORY_SCAN_DEPTHS.has(depth)) result.nestedRepositoryScanDepth = depth;
  }
  if (isString(candidate.npmRegistry)) {
    const registry = normalizeNpmRegistry(candidate.npmRegistry.trim());
    if (registry !== null) result.npmRegistry = registry;
  }
  if (isString(candidate.worktreeDirectory)) {
    result.worktreeDirectory = candidate.worktreeDirectory.trim().slice(0, 4096);
  }
};
