import React from 'react';

import { SettingsCardPill } from '@/components/sections/shared/SettingsCards';
import { useI18n } from '@/lib/i18n';
import type { DbHealthEntry } from '@/lib/db-bindings/health';

import { healthBadgeOf } from './healthPresentation';

/**
 * Shows what the last health check found. Nothing is rendered before the first
 * check, so a card does not claim a state the app has not observed while a
 * check is still running.
 */
export const DatabaseHealthPill: React.FC<{
  entry: DbHealthEntry | undefined;
  checking?: boolean;
}> = ({ entry, checking = false }) => {
  const { t } = useI18n();
  const badge = healthBadgeOf(entry, t);
  if (checking) {
    return (
      <SettingsCardPill tone="neutral">
        <span aria-live="polite">{t('settings.db.health.checking')}</span>
      </SettingsCardPill>
    );
  }
  if (!badge) return null;
  return (
    <SettingsCardPill tone={badge.tone}>
      <span title={badge.title}>{badge.label}</span>
    </SettingsCardPill>
  );
};
