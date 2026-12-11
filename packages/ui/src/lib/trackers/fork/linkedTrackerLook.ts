import type { I18nKey } from '@/lib/i18n';
import { trackerStateLabel } from '../stateLook';
import type { TrackerDescriptor } from '../types';

type TrackerState = Parameters<typeof trackerStateLabel>[0];

export const linkedTrackerStateLabel = (
  state: TrackerState,
  provider: string,
  t: (key: I18nKey) => string,
  descriptors: readonly TrackerDescriptor[],
): string => trackerStateLabel(
  state,
  t,
  descriptors.some((descriptor) => descriptor.id === provider && descriptor.capabilities.translatedStates === true),
);
