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

  it('reports no registry when nothing is configured', () => {
    expect(resolveNpmRegistryInfo({ env: {}, npmrcRegistry: null })).toEqual({ url: null, source: 'default' });
  });
});
