import React from 'react';

import { useDbBindingStore } from '@/stores/useDbBindingStore';
import {
  buildDatabaseMentionChipMap,
  listDbMentionOptions,
  type DatabaseMentionChip,
  type DbMentionOption,
} from './dbMentionModel';

export function useDbMentionRows(
  directory: string | null | undefined,
  query: string,
): DbMentionOption[] {
  const dir = directory ?? '';
  const bindings = useDbBindingStore((state) => (
    dir ? state.stateByDirectory[dir]?.bindings : undefined
  ));
  const requestedRef = React.useRef<Set<string>>(new Set());

  React.useEffect(() => {
    if (!dir || requestedRef.current.has(dir)) return;
    requestedRef.current.add(dir);
    try {
      void Promise.resolve(useDbBindingStore.getState().ensureState(dir)).catch(() => false);
    } catch {
      // The gateway is optional; a missing state API just leaves the group out.
    }
  }, [dir]);

  return React.useMemo(
    () => listDbMentionOptions(bindings ?? [], query),
    [bindings, query],
  );
}

export function useDbMentionChips(
  directory: string | null | undefined,
  readonlyLabel: string,
  readwriteLabel: string,
): ReadonlyMap<string, DatabaseMentionChip> {
  const dir = directory ?? '';
  const bindings = useDbBindingStore((state) => (
    dir ? state.stateByDirectory[dir]?.bindings : undefined
  ));
  const labels = React.useMemo(
    () => ({ readonly: readonlyLabel, readwrite: readwriteLabel }),
    [readonlyLabel, readwriteLabel],
  );
  return React.useMemo(
    () => buildDatabaseMentionChipMap(bindings ?? [], labels),
    [bindings, labels],
  );
}
