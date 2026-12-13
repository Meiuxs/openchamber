import React from 'react';

import { markProjectSourceUpdated, type ProjectDataSource } from '@/lib/work-status/fork/projectRefresh';

export const useRunOnProjectRefreshToken = (
  token: number,
  enabled: boolean,
  run: () => void,
): void => {
  const appliedToken = React.useRef(token);
  React.useEffect(() => {
    if (!enabled || token === appliedToken.current) return;
    appliedToken.current = token;
    run();
  }, [enabled, run, token]);
};

export const useMarkProjectSourceUpdated = (
  directory: string | null,
  source: ProjectDataSource,
  active: boolean,
): void => {
  React.useEffect(() => {
    if (active) markProjectSourceUpdated(directory, source);
  }, [active, directory, source]);
};
