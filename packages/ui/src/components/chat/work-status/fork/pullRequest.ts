import type { PrVisualSummary } from '@/stores/useGitHubPrStatusStore';

export const openOnlyPullRequest = (summary: PrVisualSummary | null): PrVisualSummary | null => {
  if (!summary) return null;
  return summary.prState.trim().toLowerCase() === 'open' ? summary : null;
};
