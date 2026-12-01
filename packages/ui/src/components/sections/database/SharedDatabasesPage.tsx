import React from 'react';

import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { useI18n } from '@/lib/i18n';

import { SharedLibraryView } from './SharedLibraryView';

export const SharedDatabasesPage: React.FC = () => {
  const { t } = useI18n();
  return (
    <SettingsPageLayout title={t('settings.page.sharedDatabases.title')} namedBySidebar>
      <SharedLibraryView />
    </SettingsPageLayout>
  );
};
