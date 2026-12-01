import React from 'react';

import { SettingsChipGroup } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';

import type { DatabaseSettingsView } from './databaseView';

export const DatabaseScopeSwitcher: React.FC<{ view: DatabaseSettingsView }> = ({ view }) => {
  const { t } = useI18n();
  return (
    <SettingsChipGroup<DatabaseSettingsView>
      value={view}
      aria-label={t('settings.db.scope.aria')}
      className="mb-3"
      options={[
        { value: 'project', label: t('settings.db.scope.project') },
        { value: 'shared', label: t('settings.db.scope.shared') },
      ]}
      onChange={(next) => {
        useUIStore.getState().openSettingsAt(next === 'shared' ? 'shared-databases' : 'databases');
      }}
    />
  );
};
