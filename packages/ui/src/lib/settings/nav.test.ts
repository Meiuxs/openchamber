import { describe, expect, test } from 'bun:test';

import type { SettingsPageMeta, SettingsRuntimeContext } from './metadata';
import { getSettingsPageMeta } from './metadata';
import {
  isSettingsNavPage,
  isSettingsNavPageActive,
  settingsCommandPages,
  settingsNavPages,
} from './nav';

const runtimeCtx: SettingsRuntimeContext = {
  isVSCode: false,
  isWeb: false,
  isDesktop: true,
  isMobile: false,
  routingAvailable: false,
  enterpriseMode: false,
  jevBlockedByEnterprise: false,
  accountsAvailable: false,
};

const metaOf = (slug: string): SettingsPageMeta[] => {
  const meta = getSettingsPageMeta(slug);
  return meta ? [meta] : [];
};

describe('settings nav pages', () => {
  test('keeps databases and drops shared databases plus home', () => {
    const pages = ['home', 'databases', 'shared-databases', 'mcp'].flatMap(metaOf);
    expect(settingsNavPages(pages).map((page) => page.slug)).toEqual(['databases', 'mcp']);
  });

  test('reports shared databases as a non-nav page', () => {
    const shared = metaOf('shared-databases')[0];
    const databases = metaOf('databases')[0];
    if (!shared || !databases) throw new Error('metadata missing');
    expect(isSettingsNavPage(shared)).toBe(false);
    expect(isSettingsNavPage(databases)).toBe(true);
  });

  test('keeps the databases entry active on the shared view', () => {
    expect(isSettingsNavPageActive('databases', 'databases')).toBe(true);
    expect(isSettingsNavPageActive('databases', 'shared-databases')).toBe(true);
    expect(isSettingsNavPageActive('mcp', 'shared-databases')).toBe(false);
    expect(isSettingsNavPageActive('mcp', 'mcp')).toBe(true);
  });

  test('lists one databases entry for command palette settings', () => {
    const slugs = settingsCommandPages(runtimeCtx).map((page) => page.slug);
    expect(slugs).toContain('databases');
    expect(slugs).not.toContain('shared-databases');
  });
});
