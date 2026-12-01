import type { SettingsPageMeta, SettingsPageSlug } from './metadata';

const NON_NAV_PAGE_SLUGS: ReadonlySet<SettingsPageSlug> = new Set<SettingsPageSlug>([
  'home',
  'shared-databases',
]);

export const isSettingsNavPage = (page: SettingsPageMeta): boolean => !NON_NAV_PAGE_SLUGS.has(page.slug);

export const settingsNavPages = (pages: readonly SettingsPageMeta[]): SettingsPageMeta[] =>
  pages.filter(isSettingsNavPage);
