import React from 'react';

import { useI18n } from '@/lib/i18n';
import type { DbGatewayAvailability } from '@/lib/db-bindings/api';

export const GatewayAvailabilityBanner: React.FC<{ gateway: DbGatewayAvailability | undefined }> = ({ gateway }) => {
  const { t } = useI18n();
  if (!gateway || gateway.available) return null;
  return (
    <div
      role="status"
      className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2"
    >
      <p className="typography-meta font-medium text-amber-700 dark:text-amber-300">
        {t('settings.db.gateway.unavailableTitle')}
      </p>
      <p className="mt-1 typography-micro text-muted-foreground">
        {t('settings.db.gateway.unavailableDescription', { reason: gateway.reason ?? '' })}
      </p>
    </div>
  );
};
