import { describe, expect, test } from 'bun:test';

import type { SettingsPageMeta } from './metadata';
import { getSettingsPageMeta } from './metadata';
import { isSettingsNavPage, settingsNavPages } from './nav';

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
});
