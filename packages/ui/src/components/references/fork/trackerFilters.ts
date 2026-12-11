import * as React from 'react';

import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { TrackerItemSummary } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import type { TrackerListFacets } from '@/lib/trackers/types';

import type { ReferenceFilterGroup } from '../referenceFilterPanel';
import type { ReferencePickerItem } from '../referencePickerItems';
import type { ReferenceBrowser } from '../useReferenceBrowser';

const ALL_FEATURES = '*';
const NO_FEATURES: readonly string[] = [];

export const trackerFeatureFacets = (facets: TrackerListFacets | undefined): readonly string[] => (
    facets?.feature ?? NO_FEATURES
);

interface TrackerFeatureFilter {
    summary: string | null;
    group: ReferenceFilterGroup | null;
}

export function useTrackerFeatureFilter(browser: ReferenceBrowser): TrackerFeatureFilter {
    const { t } = useI18n();
    const { source, trackerDescriptor } = browser;
    const { feature } = browser.trackerFilter;
    const features = React.useMemo(() => {
        const slugs = new Set<string>(browser.trackerFeatures);
        if (feature) slugs.add(feature);
        return [...slugs].sort((a, b) => a.localeCompare(b));
    }, [browser.trackerFeatures, feature]);
    const offered = Boolean(trackerDescriptor.capabilities.feature && features.length > 0);
    if (source === 'repository' || !offered) return { summary: null, group: null };
    const options = [ALL_FEATURES, ...features];
    return {
        summary: feature,
        group: {
            label: t('references.picker.filter.group.feature'),
            value: feature ?? ALL_FEATURES,
            options: options.map((option) => ({
                value: option,
                label: option === ALL_FEATURES ? t('references.picker.filter.tracker.feature.all') : option,
            })),
            onSelect: (next) => {
                const option = options.find((entry) => entry === next);
                if (option) browser.selectTrackerFilter({ feature: option === ALL_FEATURES ? null : option });
            },
            taken: false,
        },
    };
}

export function useTrackerIdentifierOpener({
    tracker,
    items,
    containerId,
    previewItem,
    openItem,
    setQuery,
}: {
    tracker: string | null;
    items: readonly TrackerItemSummary[];
    containerId: string | null | undefined;
    previewItem: ReferencePickerItem | null;
    openItem: (item: ReferencePickerItem) => void;
    setQuery: (query: string) => void;
}): (identifier: string) => Promise<void> {
    const { trackers } = useRuntimeAPIs();
    const instance = previewItem?.source === 'tracker' ? previewItem.item.instance : undefined;
    return async (identifier) => {
        if (!tracker) return;
        const wanted = identifier.trim().toLowerCase();
        const shown = items.find((item) => item.identifier.toLowerCase() === wanted);
        if (shown) {
            openItem({ source: 'tracker', provider: tracker, item: shown });
            return;
        }
        const read = await trackers?.get(tracker, identifier.trim(), containerId, instance).catch(() => null);
        if (read && read.connected && read.item) {
            openItem({ source: 'tracker', provider: tracker, item: read.item });
            return;
        }
        setQuery(identifier);
    };
}
