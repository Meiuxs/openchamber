import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';

export const TrackerBlockedMarker: React.FC<{ blocked: boolean }> = ({ blocked }) => {
    const { t } = useI18n();
    if (!blocked) return null;
    return (
        <span className="inline-flex items-center gap-0.5">
            <Icon name="lock" className="size-3.5" />
            {t('references.picker.preview.blocked')}
        </span>
    );
};
