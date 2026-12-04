import { describe, expect, test } from 'bun:test';

import type { I18nParams } from '@/lib/i18n';

import { healthBadgeOf, mcpStatusDescription, type HealthTranslator } from './healthPresentation';

const translate: HealthTranslator = (key, params?: I18nParams) => {
  const suffix = params ? `(${Object.values(params).join(',')})` : '';
  return `${key}${suffix}`;
};

describe('database health presentation', () => {
  test('shows a reachable database after a successful probe', () => {
    expect(healthBadgeOf({ ok: true, at: 1, source: 'probe', detail: 'dbhub 2.1.0' }, translate)).toEqual({
      tone: 'success',
      label: 'settings.db.health.reachable',
      description: 'dbhub 2.1.0',
    });
  });

  test('names the failure kind and the cause for an unreachable database', () => {
    const badge = healthBadgeOf({
      ok: false,
      kind: 'connection',
      error: 'connect ECONNREFUSED 10.0.0.9:3306',
      at: 1,
      source: 'probe',
    }, translate);

    expect(badge?.tone).toBe('error');
    expect(badge?.label).toBe('settings.db.health.unreachable');
    expect(badge?.description).toBe('settings.db.health.kind.connection · connect ECONNREFUSED 10.0.0.9:3306');
    expect(badge?.title).toBe('connect ECONNREFUSED 10.0.0.9:3306');
  });

  test('falls back to the plain cause when the server did not classify it', () => {
    const badge = healthBadgeOf({ ok: false, error: 'offline', at: 1, source: 'probe' }, translate);
    expect(badge?.description).toBe('offline');
  });

  test('a failed query is reported separately from an unreachable database', () => {
    const badge = healthBadgeOf({
      ok: false,
      kind: 'startup',
      error: 'Could not start npx: ENOENT',
      at: 1,
      source: 'execute',
    }, translate);

    expect(badge?.label).toBe('settings.db.health.lastFailed');
    expect(badge?.description).toBe('settings.db.health.kind.startup · Could not start npx: ENOENT');
  });

  test('a successful query adds no badge', () => {
    expect(healthBadgeOf({ ok: true, at: 1, source: 'execute' }, translate)).toBeNull();
  });

  test('no badge before anything was checked', () => {
    expect(healthBadgeOf(undefined, translate)).toBeNull();
  });

  test('the MCP failure description keeps the cause and drops stack frames', () => {
    const error = [
      'Fatal error: Error: connect ECONNREFUSED 10.0.0.9:3306',
      '    at main (file:///tmp/dbhub/dist/index.js:1975:5)',
    ].join('\n');
    expect(mcpStatusDescription(error)).toBe('connect ECONNREFUSED 10.0.0.9:3306');
    expect(mcpStatusDescription('   ')).toBeUndefined();
    expect(mcpStatusDescription(undefined)).toBeUndefined();
  });
});
