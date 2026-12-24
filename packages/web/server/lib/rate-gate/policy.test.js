import { describe, expect, it } from 'vitest';

import {
  accountKeyFromSecret,
  createAccountResolver,
  matchesGateway,
  normalizeGateway,
  parseDurationMs,
  parseGatewayText,
  parseRateLimitHeaders,
  parseRateLimitRecord,
  parseRateLimitRecordDetailed,
  parseResetValue,
  parseResetValueWithKind,
  resolveRateGateConfig,
} from './policy.js';

const headers = (map) => ({ get: (name) => map[name.toLowerCase()] ?? null });

describe('gateway normalization', () => {
  it('keeps origin and path prefix, drops trailing slash', () => {
    expect(normalizeGateway('http://llm-gw.corp.example.com/')).toBe('http://llm-gw.corp.example.com');
    expect(normalizeGateway('https://gw.corp/v1/')).toBe('https://gw.corp/v1');
  });

  it('rejects credentials, query, fragment and non-http schemes', () => {
    for (const value of ['http://user:pw@gw.corp', 'http://gw.corp/?x=1', 'http://gw.corp/#a', 'file:///etc/passwd', 'gw.corp']) {
      expect(normalizeGateway(value)).toBeNull();
    }
  });

  it('matches a request URL under the configured prefix only', () => {
    expect(matchesGateway('http://gw.corp/v1/chat/completions', ['http://gw.corp/v1'])).toBe(true);
    expect(matchesGateway('http://gw.corp/v2/chat/completions', ['http://gw.corp/v1'])).toBe(false);
    expect(matchesGateway('http://other.corp/v1/chat', ['http://gw.corp/v1'])).toBe(false);
  });

  it('parses multiline text and caps at 50 entries', () => {
    expect(parseGatewayText('http://a.corp\n\n http://b.corp ')).toEqual(['http://a.corp', 'http://b.corp']);
    expect(parseGatewayText(Array.from({ length: 60 }, (_, i) => `http://gw${i}.corp`))).toHaveLength(50);
  });
});

describe('config resolution', () => {
  it('falls back to defaults with no settings and no policy', () => {
    expect(resolveRateGateConfig(null, null)).toEqual({
      config: { requests: 100, windowMinutes: 10, gateways: [] },
      caps: { requests: null, windowMinutes: null },
    });
  });

  it('lets the user tighten and clamps anything above the policy cap', () => {
    const { config, caps } = resolveRateGateConfig(
      { modelRateLimitRequests: 40, modelRateLimitWindowMinutes: 5 },
      { requests: 100, windowMinutes: 10, gateways: ['http://gw.corp'] },
    );
    expect(config).toEqual({ requests: 40, windowMinutes: 5, gateways: ['http://gw.corp'] });
    expect(caps).toEqual({ requests: 100, windowMinutes: 10 });
    expect(resolveRateGateConfig({ modelRateLimitRequests: 500 }, { requests: 100 }).config.requests).toBe(100);
  });

  it('falls back to policy gateways when the user list is empty', () => {
    expect(resolveRateGateConfig({ modelRateLimitGateways: '' }, { gateways: ['http://gw.corp'] }).config.gateways)
      .toEqual(['http://gw.corp']);
  });
});

describe('rate limit headers', () => {
  it('accepts epoch ms, epoch s and seconds from now for reset', () => {
    const now = 1_700_000_000_000;
    expect(parseRateLimitHeaders(headers({ 'x-ratelimit-remaining': '7', 'x-ratelimit-reset': '1700000600000' }), now).resetAt).toBe(1_700_000_600_000);
    expect(parseRateLimitHeaders(headers({ 'x-ratelimit-reset': '1700000600' }), now).resetAt).toBe(1_700_000_600_000);
    expect(parseRateLimitHeaders(headers({ 'x-ratelimit-reset': '60' }), now).resetAt).toBe(now + 60_000);
  });

  it('reads the request dimension of OpenAI and Anthropic style headers', () => {
    const now = 1_700_000_000_000;
    expect(parseRateLimitHeaders(headers({
      'x-ratelimit-remaining-requests': '42',
      'x-ratelimit-remaining-tokens': '9000',
      'x-ratelimit-reset-requests': '1s',
      'x-ratelimit-reset-tokens': '10s',
    }), now)).toEqual({ remaining: 42, resetAt: now + 1_000, retryAfterMs: null });

    expect(parseRateLimitHeaders(headers({
      'anthropic-ratelimit-requests-remaining': '3',
      'anthropic-ratelimit-requests-reset': '2026-11-22T10:00:00Z',
    }), now)).toEqual({ remaining: 3, resetAt: Date.parse('2026-11-22T10:00:00Z'), retryAfterMs: null });
  });

  it('reads the standard ratelimit-* request headers', () => {
    const now = 1_700_000_000_000;
    expect(parseRateLimitHeaders(headers({
      'ratelimit-remaining': '4',
      'ratelimit-reset': '30',
      'ratelimit-limit': '100',
    }), now)).toEqual({ remaining: 4, resetAt: now + 30_000, retryAfterMs: null });
    expect(parseRateLimitHeaders(headers({
      'ratelimit-remaining': '2',
      'ratelimit-reset': '1700000060',
    }), now)).toEqual({ remaining: 2, resetAt: 1_700_000_060_000, retryAfterMs: null });
  });

  it('parses durations, retry-after headers and an already-decoded record', () => {
    const now = 1_700_000_000_000;
    expect(parseDurationMs('1m30s')).toBe(90_000);
    expect(parseDurationMs('250ms')).toBe(250);
    expect(parseDurationMs('soon')).toBeNull();
    expect(parseResetValue('2m', now)).toBe(now + 120_000);
    expect(parseRateLimitRecord({ 'Retry-After': '2' }, now).retryAfterMs).toBe(2_000);
    expect(parseRateLimitRecord({ 'Retry-After': '1m30s' }, now).retryAfterMs).toBe(90_000);
    expect(parseRateLimitRecord({ 'retry-after-ms': '750' }, now).retryAfterMs).toBe(750);
  });

  it('keeps whether a reset is relative or absolute', () => {
    const now = 1_700_000_000_000;
    expect(parseResetValueWithKind('60s', now)).toEqual({ resetAt: now + 60_000, resetKind: 'relative' });
    expect(parseResetValueWithKind('6m0s', now)).toEqual({ resetAt: now + 360_000, resetKind: 'relative' });
    expect(parseResetValueWithKind(120, now)).toEqual({ resetAt: now + 120_000, resetKind: 'relative' });
    expect(parseResetValueWithKind(now + 60_000, now)).toEqual({ resetAt: now + 60_000, resetKind: 'absolute' });
    expect(parseResetValueWithKind(Math.floor((now + 60_000) / 1000), now)).toEqual({
      resetAt: now + 60_000,
      resetKind: 'absolute',
    });
    expect(parseResetValueWithKind('Tue, 14 Nov 2023 22:14:20 GMT', now)).toEqual({
      resetAt: Date.parse('Tue, 14 Nov 2023 22:14:20 GMT'),
      resetKind: 'absolute',
    });
    expect(parseRateLimitRecordDetailed({ 'x-ratelimit-reset': '60s' }, now)).toMatchObject({
      resetAt: now + 60_000,
      resetKind: 'relative',
    });
  });

  it('ignores missing and garbage values', () => {
    expect(parseRateLimitHeaders(headers({}), 1)).toEqual({ remaining: null, resetAt: null, retryAfterMs: null });
    expect(parseRateLimitHeaders(headers({ 'x-ratelimit-remaining': 'lots', 'x-ratelimit-reset': 'soon' }), 1))
      .toEqual({ remaining: null, resetAt: null, retryAfterMs: null });
  });
});

describe('account resolution', () => {
  const deps = (overrides = {}) => ({
    readCredentialEntries: async () => [{ id: 'cred-1', integrationID: 'intranet', active: true, label: 'me@corp' }],
    readCredentialMap: async () => ({}),
    readProviderConfig: () => null,
    now: () => 0,
    cacheTtlMs: 10_000,
    ...overrides,
  });

  it('keys a stored credential by its stable id and keeps the label', async () => {
    await expect(createAccountResolver(deps())('intranet')).resolves.toEqual({ key: 'credential:cred-1', label: 'me@corp', credentialID: 'cred-1' });
  });

  it('matches the integration ID OpenCode reports for the provider', async () => {
    const resolve = createAccountResolver(deps({
      readCredentialEntries: async () => [{ id: 'cred-console', integrationID: 'opencode', active: true, label: 'Console' }],
      resolveIntegrationID: async (providerID) => (providerID === 'opencode-go' ? 'opencode' : providerID),
    }));
    await expect(resolve('opencode-go')).resolves.toEqual({ key: 'credential:cred-console', label: 'Console', credentialID: 'cred-console' });
  });

  it('looks up the credential map by integration ID but the provider config by provider ID', async () => {
    const envOnly = createAccountResolver(deps({
      readCredentialEntries: async () => [],
      readCredentialMap: async () => ({ 'openai-login': { key: 'env-key' } }),
      resolveIntegrationID: async () => 'openai-login',
    }));
    await expect(envOnly('custom-id')).resolves.toEqual({
      key: `key:${accountKeyFromSecret('env-key')}`,
      label: null,
    });

    const configOnly = createAccountResolver(deps({
      readCredentialEntries: async () => [],
      readCredentialMap: async () => ({}),
      resolveIntegrationID: async () => 'openai-login',
      readProviderConfig: (providerID) => (providerID === 'custom-id' ? { apiKey: 'config-key' } : null),
    }));
    await expect(configOnly('custom-id')).resolves.toEqual({
      key: `key:${accountKeyFromSecret('config-key')}`,
      label: null,
    });
  });

  it('keys stored API keys by token so duplicate and mixed storage share one budget', async () => {
    const entries = [
      { id: 'cred-a', integrationID: 'first', active: true, label: 'First', value: { type: 'key', key: 'shared-token' } },
      { id: 'cred-b', integrationID: 'second', active: true, label: 'Second', value: { type: 'key', key: 'shared-token' } },
    ];
    const resolver = createAccountResolver(deps({
      readCredentialEntries: async () => entries,
      readProviderConfig: (providerID) => (providerID === 'third' ? { apiKey: 'shared-token' } : null),
    }));
    const expected = { key: `key:${accountKeyFromSecret('shared-token')}` };
    await expect(resolver('first')).resolves.toEqual({ ...expected, label: 'First', credentialID: 'cred-a' });
    await expect(resolver('second')).resolves.toEqual({ ...expected, label: 'Second', credentialID: 'cred-b' });
    await expect(createAccountResolver(deps({
      readCredentialEntries: async () => [],
      readCredentialMap: async () => ({}),
      readProviderConfig: () => ({ apiKey: 'shared-token' }),
    }))('third')).resolves.toEqual({ ...expected, label: null });
  });

  it('keeps an OAuth credential id stable across token refresh and exposes its access token alias', async () => {
    const oauth = (access) => ({ id: 'cred-oauth', integrationID: 'intranet', active: true, label: 'Login', value: { type: 'oauth', access, refresh: 'refresh' } });
    const first = createAccountResolver(deps({ readCredentialEntries: async () => [oauth('access-one')] }));
    const second = createAccountResolver(deps({ readCredentialEntries: async () => [oauth('access-two')] }));
    await expect(first('intranet')).resolves.toEqual({
      key: 'credential:cred-oauth',
      label: 'Login',
      aliases: [`key:${accountKeyFromSecret('access-one')}`],
      credentialID: 'cred-oauth',
    });
    expect((await second('intranet')).key).toBe('credential:cred-oauth');
  });

  it('falls back to a key hash, then the provider id', async () => {
    const envOnly = deps({
      readCredentialEntries: async () => [],
      readCredentialMap: async () => ({ intranet: { key: 'env-key' } }),
    });
    await expect(createAccountResolver(envOnly)('intranet')).resolves.toEqual({
      key: `key:${accountKeyFromSecret('env-key')}`,
      label: null,
    });

    const configured = deps({
      readCredentialEntries: async () => [],
      readCredentialMap: async () => ({}),
      readProviderConfig: () => ({ apiKey: 'config-key' }),
    });
    await expect(createAccountResolver(configured)('intranet')).resolves.toEqual({
      key: `key:${accountKeyFromSecret('config-key')}`,
      label: null,
    });

    const bare = deps({ readCredentialEntries: async () => [], readCredentialMap: async () => ({}) });
    await expect(createAccountResolver(bare)('intranet')).resolves.toEqual({ key: 'provider:intranet', label: null });
  });

  it('keeps the account key when the token rotates', async () => {
    const first = deps({ readCredentialEntries: async () => [{ id: 'cred-1', integrationID: 'intranet', active: true }] });
    const second = deps({ readCredentialEntries: async () => [{ id: 'cred-1', integrationID: 'intranet', active: true, label: 'rotated' }] });
    expect((await createAccountResolver(first)('intranet')).key).toBe((await createAccountResolver(second)('intranet')).key);
  });

  it('caches per provider for the ttl and invalidates explicitly or on clear', async () => {
    let reads = 0;
    const cached = deps({
      readCredentialEntries: async () => {
        reads += 1;
        return [{ id: 'c', integrationID: 'intranet', active: true }];
      },
    });
    const resolve = createAccountResolver(cached);
    await resolve('intranet');
    await resolve('intranet');
    expect(reads).toBe(1);
    resolve.invalidate('intranet');
    await resolve('intranet');
    expect(reads).toBe(2);
    resolve.invalidate();
    await resolve('intranet');
    expect(reads).toBe(3);
    resolve.clear();
    await resolve('intranet');
    expect(reads).toBe(4);
  });

  it('resolves a stored credential by id without it being active', async () => {
    let active = 'cred-a';
    const resolve = createAccountResolver(deps({
      readCredentialEntries: async () => [
        { id: 'cred-a', integrationID: 'intranet', active: active === 'cred-a', label: 'Active', value: { type: 'key', key: 'secret-a' } },
        { id: 'cred-b', integrationID: 'intranet', active: active === 'cred-b', label: 'Borrowed', value: { type: 'oauth', access: 'access-b' } },
      ],
    }));
    const borrowed = await resolve.resolveCredential('cred-b', 'intranet');
    expect(borrowed).toMatchObject({
      key: 'credential:cred-b',
      label: 'Borrowed',
      credentialID: 'cred-b',
      aliases: [`key:${accountKeyFromSecret('access-b')}`],
    });
    expect(await resolve.resolveCredential('missing', 'intranet')).toBeNull();
    expect((await resolve('intranet')).credentialID).toBe('cred-a');
    active = 'cred-b';
    expect((await resolve('intranet')).credentialID).toBe('cred-a');
    resolve.invalidate('intranet');
    expect((await resolve('intranet')).credentialID).toBe('cred-b');
  });

  it('falls through when the credential store throws', async () => {
    const broken = deps({
      readCredentialEntries: async () => { throw new Error('offline'); },
      readCredentialMap: async () => ({ intranet: { key: 'env-key' } }),
    });
    await expect(createAccountResolver(broken)('intranet')).resolves.toMatchObject({ key: `key:${accountKeyFromSecret('env-key')}` });
  });
});
