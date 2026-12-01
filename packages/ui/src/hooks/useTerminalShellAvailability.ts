import React from 'react';

import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { TerminalShell } from '@/lib/api/types';
import { loadTerminalShells, shellIsAvailable, type AvailableTerminalShells } from '@/lib/terminalShellAvailability';

export const useTerminalShellAvailability = (shell: TerminalShell): boolean => {
  const { terminal } = useRuntimeAPIs();
  const [available, setAvailable] = React.useState<AvailableTerminalShells>(null);

  React.useEffect(() => {
    let cancelled = false;
    void loadTerminalShells(terminal).then((shells) => {
      if (!cancelled) setAvailable(shells);
    });
    return () => { cancelled = true; };
  }, [terminal]);

  return shellIsAvailable(available, shell);
};
