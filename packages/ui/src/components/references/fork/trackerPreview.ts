import type { TrackerItem, TrackerItemSummary } from '@/lib/api/types';
import type { TrackerDescriptor } from '@/lib/trackers/types';
import { useI18n } from '@/lib/i18n';
import { referenceLinkHref } from '@/lib/router';
import { commentTrackerItem } from '@/lib/trackers/mutations';
import { trackerStateLabel } from '@/lib/trackers/stateLook';

type TrackerPreviewForkFields = {
    feature: string | null;
    blockedBy: readonly string[];
    blocked: boolean;
    externalUrl: boolean | undefined;
    stateLabel: string;
    copyUrl: string;
};

export function useForkTrackerPreview(
    issue: TrackerItemSummary,
    full: TrackerItem | null,
    listed: TrackerItemSummary,
    capabilities: Pick<TrackerDescriptor['capabilities'], 'externalUrl' | 'translatedStates'>,
): TrackerPreviewForkFields {
    const { t } = useI18n();
    const feature = issue.feature ?? full?.feature ?? listed.feature ?? null;
    const blockedBy = issue.blockedBy ?? full?.blockedBy ?? listed.blockedBy ?? [];
    const blocked = issue.blocked ?? full?.blocked ?? listed.blocked ?? false;
    const externalUrl = capabilities.externalUrl;
    const stateLabel = issue.state ? trackerStateLabel(issue.state, t, capabilities.translatedStates === true) : '';
    const copyUrl = externalUrl ? issue.url : (referenceLinkHref(issue.url) ?? issue.url);
    return { feature, blockedBy, blocked, externalUrl, stateLabel, copyUrl };
}

export const trackerItemCommenter = (item: TrackerItemSummary, onRefresh?: () => Promise<void>) => (
    onRefresh ? async (body: string) => {
        await commentTrackerItem(item.provider, { id: item.id, body, containerId: item.container?.id ?? undefined });
        await onRefresh();
        return true;
    } : undefined
);
