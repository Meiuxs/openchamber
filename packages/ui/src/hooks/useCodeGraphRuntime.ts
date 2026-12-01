import React from 'react';

import { useCodeGraphStore } from '@/stores/useCodeGraphStore';

export const useCodeGraphRuntimeRefresh = (): void => {
  const refreshRuntime = useCodeGraphStore((state) => state.refreshRuntime);

  React.useEffect(() => {
    void refreshRuntime();
  }, [refreshRuntime]);
};
