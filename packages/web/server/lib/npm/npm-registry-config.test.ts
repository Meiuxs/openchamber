import { describe, expect, it } from 'vitest';

import { resolveNpmRegistryInfo } from './npm-registry-config.js';

describe('resolveNpmRegistryInfo', () => {
  it('prefers the enterprise policy registry', () => {
    expect(resolveNpmRegistryInfo({
      policyRegistry: 'https://policy.example/',
      profileRegistry: 'https://profile.example/',
      env: { npm_config_registry: 'https://env.example/' },
      npmrcRegistry: 'https://npmrc.example/',
    })).toEqual({ url: 'https://policy.example/', source: 'policy' });
  });

  it('uses npm_config_registry before the profile setting', () => {
    expect(resolveNpmRegistryInfo({
      profileRegistry: 'https://profile.example/',
      env: { npm_config_registry: 'https://env.example/' },
      npmrcRegistry: 'https://npmrc.example/',
    })).toEqual({ url: 'https://env.example/', source: 'env' });
  });

  it('uses the profile setting outside enterprise mode', () => {
    expect(resolveNpmRegistryInfo({
      profileRegistry: 'https://profile.example/',
      env: {},
      npmrcRegistry: 'https://npmrc.example/',
    })).toEqual({ url: 'https://profile.example/', source: 'profile' });
  });

  it('falls back to the user .npmrc', () => {
    expect(resolveNpmRegistryInfo({ env: {}, npmrcRegistry: 'https://npmrc.example/' }))
      .toEqual({ url: 'https://npmrc.example/', source: 'npmrc' });
  });

  it('fails closed in enterprise mode when the policy pins no registry', () => {
    expect(resolveNpmRegistryInfo({
      required: true,
      env: { npm_config_registry: 'https://registry.npmjs.org/', OPENCHAMBER_NPM_REGISTRY: 'https://public.example/' },
      npmrcRegistry: 'https://registry.npmjs.org/',
    })).toEqual({ url: null, source: 'default' });
  });

  it('prefers OPENCHAMBER_NPM_REGISTRY over the generic npm environment', () => {
    expect(resolveNpmRegistryInfo({
      env: { OPENCHAMBER_NPM_REGISTRY: 'https://openchamber.example/', npm_config_registry: 'https://npm.example/' },
      npmrcRegistry: null,
    })).toEqual({ url: 'https://openchamber.example/', source: 'env' });
  });

  it('rejects a registry URL that is not a plain http(s) origin', () => {
    expect(resolveNpmRegistryInfo({ policyRegistry: 'ftp://mirror.example/', env: {}, npmrcRegistry: null }))
      .toEqual({ url: null, source: 'default' });
    expect(resolveNpmRegistryInfo({ policyRegistry: 'https://user:secret@mirror.example/', env: {}, npmrcRegistry: null }))
      .toEqual({ url: null, source: 'default' });
  });

  it('reports no registry when nothing is configured', () => {
    expect(resolveNpmRegistryInfo({ env: {}, npmrcRegistry: null })).toEqual({ url: null, source: 'default' });
  });
});
