import * as React from 'react';

import { useDurationTickerNow } from './useDurationTicker';

export const useCodeGraphInstallDialog = ({
  open,
  state,
  onClose,
}: {
  open: boolean;
  state: string | null | undefined;
  onClose: () => void;
}): number => {
  const now = useDurationTickerNow(open && state === 'installing');
  React.useEffect(() => {
    if (open && state === 'done') onClose();
  }, [open, state, onClose]);
  return now;
};
