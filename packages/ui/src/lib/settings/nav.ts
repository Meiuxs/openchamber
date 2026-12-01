import type { SettingsPageMeta, SettingsPageSlug, SettingsRuntimeContext } from './metadata';
import { SETTINGS_PAGE_METADATA } from './metadata';

const NON_NAV_PAGE_SLUGS: ReadonlySet<SettingsPageSlug> = new Set<SettingsPageSlug>([
  'home',
  'shared-databases',
]);

export const isSettingsNavPage = (page: SettingsPageMeta): boolean => !NON_NAV_PAGE_SLUGS.has(page.slug);

export const settingsNavPages = (pages: readonly SettingsPageMeta[]): SettingsPageMeta[] =>
  pages.filter(isSettingsNavPage);

export const isSettingsNavPageActive = (
  pageSlug: SettingsPageSlug,
  activeSlug: SettingsPageSlug,
): boolean => pageSlug === activeSlug || (pageSlug === 'databases' && activeSlug === 'shared-databases');

export const settingsCommandPages = (ctx: SettingsRuntimeContext): SettingsPageMeta[] =>
  settingsNavPages(SETTINGS_PAGE_METADATA)
    .filter((page) => (page.isAvailable ? page.isAvailable(ctx) : true));
