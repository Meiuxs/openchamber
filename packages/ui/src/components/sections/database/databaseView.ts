export type DatabaseSettingsView = 'project' | 'shared';

export const databaseViewOfSlug = (slug: 'databases' | 'shared-databases'): DatabaseSettingsView =>
  slug === 'shared-databases' ? 'shared' : 'project';
