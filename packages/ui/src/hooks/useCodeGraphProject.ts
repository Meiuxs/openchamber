import * as React from 'react';

import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { useCodeGraphStore } from '@/stores/useCodeGraphStore';

export const useCodeGraphProject = (directory: string, enabled: boolean) => {
  const status = useCodeGraphStore((state) => (directory ? state.statusByDirectory[directory] : undefined));
  const refresh = useCodeGraphStore((state) => state.refresh);
  const index = useCodeGraphStore((state) => state.index);
  const decide = useCodeGraphStore((state) => state.decide);

  React.useEffect(() => {
    if (!enabled || !directory) return;
    void refresh(directory);
  }, [enabled, directory, refresh]);

  React.useEffect(() => {
    if (!enabled) return;
    return subscribeOpenchamberEvents((event) => {
      if (event.type !== 'codegraph-status') return;
      if (!directory || event.directory !== directory) return;
      void refresh(directory);
    });
  }, [enabled, directory, refresh]);

  return { status, refresh, index, decide };
};
